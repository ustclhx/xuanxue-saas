import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { m } from '../../paraglide/messages.js'
import { getLocale } from '../../paraglide/runtime.js'
import { rememberLocale } from '../i18n/preference.ts'
import { AUTH_ERROR_MESSAGES, type AuthErrorLike, authErrorMessage } from './errors.ts'
import { type SubmittedContent, SubmittedValues } from './submitted-values.tsx'
import { TURNSTILE_TOKEN_HEADER, type TurnstileState } from './turnstile.tsx'
import { useIsomorphicLayoutEffect } from './use-mounted.ts'

type AuthResult<T> = { data: T | null; error: AuthErrorLike | null }

/**
 * 点了提交后最多等人机验证多久。验证通常要 5～8 秒，2026-12-25 在高负载机器上实测最慢 19.8 秒，
 * 所以比服务端核对令牌的 8 秒上限长。到点恢复按钮，小组件继续验证，再点接着等。
 * 需要访客勾选时不计时。
 */
export const TURNSTILE_WAIT_TIMEOUT_MS = 20_000

/** 没等到令牌的原因：验证失败、超时，或访客改了内容、点了别处、离开 */
type WaitEnd = 'failed' | 'timeout' | 'cancelled'

/** 等待时访客点了这些就不再自动提交：链接，以及卡片里的其他按钮（换登录方式、第三方登录、返回、重发） */
const OTHER_ACTIONS = 'a, fieldset button'

/**
 * 调用受 Turnstile 保护的认证接口：请求带上 `x-turnstile-token`，结束后（无论成败）换新令牌；失败时按错误码给出提示文案。
 * 提交时还没有令牌就先等（`verifying`），拿到后只发一次；失败、超时或取消都不发请求。同一表单同时只处理一次提交。
 * 发请求前核对屏幕上的内容仍是点提交时的、令牌仍是当前的且没过期。
 * 提交时记下当前页面的语言，登录后进应用区（地址不带语言）沿用。
 * 返回接口的 data，失败返回 `null`（错误文案在 `error` 中）；要按错误码另作处理时传 `onError`。
 * `initialError`：进入表单时就显示的提示，提交后清除。
 * `widget`：必须放进表单，其中也包含内容核对；小组件的状态行说明正在验证或需要勾选；提交按钮不用等令牌。
 */
export function useAuthRequest(turnstile: TurnstileState, initialError: string | null = null) {
  const [error, setError] = useState<string | null>(initialError)
  // 接口返回的原始错误（错误码 / 状态），供需要按错误类型调整展示的表单使用（如登录失败的两站账户提示）
  const [failure, setFailure] = useState<AuthErrorLike | null>(null)
  const [verifying, setVerifying] = useState(false)
  const [slow, setSlow] = useState(false)
  const latest = useRef(turnstile)
  const inFlight = useRef<Promise<void> | null>(null)
  const content = useRef<SubmittedContent>({ values: null, verify: () => true })
  /** 正在等令牌时：叫醒等待去看一眼令牌；带原因时结束等待 */
  const wake = useRef<((end?: WaitEnd) => void) | null>(null)
  const cancel = useRef(() => wake.current?.('cancelled'))
  const anchor = useRef<HTMLDivElement>(null)

  useIsomorphicLayoutEffect(() => {
    latest.current = turnstile
  })
  // 离开这个表单（换登录方式、返回上一步、跳到别的页面）时取消
  useIsomorphicLayoutEffect(() => () => cancel.current(), [])

  const { token, failed, interactive } = turnstile
  useEffect(() => {
    if (token) wake.current?.()
    else if (failed) wake.current?.('failed')
  }, [token, failed])

  useEffect(() => {
    if (!verifying) return
    if (interactive) {
      anchor.current?.scrollIntoView({ block: 'nearest' })
      return
    }
    const timer = setTimeout(() => wake.current?.('timeout'), TURNSTILE_WAIT_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [verifying, interactive])

  useEffect(() => {
    if (!verifying) return
    const leave = () => cancel.current()
    const onClick = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest(OTHER_ACTIONS)) leave()
    }
    document.addEventListener('click', onClick, true)
    window.addEventListener('pagehide', leave)
    return () => {
      document.removeEventListener('click', onClick, true)
      window.removeEventListener('pagehide', leave)
    }
  }, [verifying])

  const waitForToken = useCallback(async (): Promise<{ token: string } | WaitEnd> => {
    const usable = () => {
      const { token, stale } = latest.current
      return token && !stale() ? { token } : null
    }
    const ready = usable()
    if (ready) return ready
    let end: WaitEnd | undefined
    let resume = () => {}
    wake.current = (reason) => {
      end ??= reason
      resume()
    }
    // 整个等待期间一直是 true，换几次令牌都共用同一个时限
    setVerifying(true)
    if (latest.current.token) latest.current.reset()
    else if (latest.current.failed) latest.current.retry()
    try {
      for (;;) {
        await new Promise<void>((resolve) => {
          resume = resolve
        })
        if (end) return end
        const token = usable()
        if (token) return token
        // 等到的令牌已经过期：换新的接着等
        if (latest.current.token) latest.current.reset()
      }
    } finally {
      wake.current = null
      setVerifying(false)
    }
  }, [])

  const run = useCallback(
    async <T,>(
      request: (headers: Record<string, string>) => Promise<AuthResult<T>>,
      onError?: (error: AuthErrorLike) => void,
    ) => {
      // 重复提交不发请求，但要陪第一次等到结束，否则表单会提前恢复按钮
      if (inFlight.current) {
        await inFlight.current
        return null
      }
      const { values } = content.current
      let done = () => {}
      inFlight.current = new Promise((resolve) => {
        done = resolve
      })
      try {
        setError(null)
        setFailure(null)
        setSlow(false)
        const headers: Record<string, string> = {}
        if (latest.current.enabled) {
          const result = await waitForToken()
          if (typeof result === 'string') {
            if (result === 'timeout') setSlow(true)
            return null
          }
          headers[TURNSTILE_TOKEN_HEADER] = result.token
        }
        // 内容在等待时变过（values 已清掉），或此刻变了
        if (content.current.values !== values || !content.current.verify()) return null
        content.current.values = null
        rememberLocale(getLocale())
        try {
          const result = await request(headers)
          if (result.error) {
            setFailure(result.error)
            setError(authErrorMessage(result.error))
            onError?.(result.error)
            return null
          }
          return result.data
        } catch {
          setError(AUTH_ERROR_MESSAGES.UNKNOWN)
          return null
        } finally {
          if (latest.current.enabled) latest.current.reset()
        }
      } finally {
        inFlight.current = null
        done()
      }
    },
    [waitForToken],
  )

  let status: ReactNode = null
  if (interactive) status = m.auth_human_verification_tick_box()
  // 按钮上已经写着，这里只给读屏
  else if (verifying) status = <span className="sr-only">{m.auth_verifying()}</span>
  // 提示都在小组件下方、紧挨着按钮，手机上看得到，也不把按钮顶开。失败后再点提交就会重试，不用刷新页面（刷新会丢掉填写的内容）
  let problem: string | null = null
  if (failed) problem = AUTH_ERROR_MESSAGES.TURNSTILE_FAILED
  else if (slow && !interactive) problem = AUTH_ERROR_MESSAGES.TURNSTILE_SLOW
  const widget = (
    <>
      <SubmittedValues content={content} inFlight={inFlight} onChange={cancel} />
      {turnstile.enabled ? <div ref={anchor}>{turnstile.widgetWith(status, problem)}</div> : null}
    </>
  )

  return { error, failure, setError, run, verifying, widget }
}
