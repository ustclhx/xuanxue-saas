import type { TurnstileAction } from '@xuanxue/auth/turnstile-actions'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { preload } from 'react-dom'
import { m } from '../../paraglide/messages.js'

/**
 * Cloudflare Turnstile 小组件（explicit rendering）。认证入口的请求在请求头 `x-turnstile-token` 中带上令牌，
 * 由 @xuanxue/auth 的 protection.ts 校验（docs/04-auth-and-tenancy.md §1「防刷」）。
 * 令牌只能用一次：每次请求后调用 `reset()` 换新令牌。本地开发用官方测试 site key（始终通过）。
 */

/** 与 @xuanxue/auth 的 TURNSTILE_TOKEN_HEADER 一致（有单元测试对照）；不在浏览器代码中引入 @xuanxue/auth */
export const TURNSTILE_TOKEN_HEADER = 'x-turnstile-token'

export const TURNSTILE_SCRIPT_URL =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

interface TurnstileRenderOptions {
  sitekey: string
  action: TurnstileAction
  callback: (token: string) => void
  'expired-callback': () => void
  'error-callback': () => void
  'before-interactive-callback': () => void
  'after-interactive-callback': () => void
}

interface TurnstileApi {
  render(container: HTMLElement, options: TurnstileRenderOptions): string | undefined
  reset(widgetId: string): void
  remove(widgetId: string): void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

/**
 * 登录、注册、找回密码页在渲染时调用（含服务端）：浏览器拿到 HTML 就下载脚本，不等页面脚本就绪。
 * 只下载不执行，执行与失败处理仍在 {@link loadTurnstile}。其他页面不调用：订阅卡等要到访客使用表单才联系验证服务。
 */
export function preloadTurnstile(siteKey: string | null): void {
  if (siteKey) preload(TURNSTILE_SCRIPT_URL, { as: 'script' })
}

/**
 * 令牌自签发起 300 秒有效（https://developers.cloudflare.com/turnstile/get-started/server-side-validation/ ，2026-12-25 核对），
 * 留 10 秒给提交路上的时间。平时到期由小组件自动换新；页面被浏览器挂起（后退缓存、休眠）时它来不及换，提交前按这个判断。
 */
const TOKEN_MAX_AGE_MS = 290_000

let scriptPromise: Promise<TurnstileApi> | undefined

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile)
  scriptPromise ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = TURNSTILE_SCRIPT_URL
    script.async = true
    // 失败后清掉，重试时重新下载；拦截工具可能返回一份空脚本，按失败处理
    const fail = () => {
      scriptPromise = undefined
      reject(new Error('failed to load turnstile'))
    }
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : fail())
    script.onerror = fail
    document.head.appendChild(script)
  })
  return scriptPromise
}

export interface TurnstileState {
  /** 是否启用（site key 非空） */
  readonly enabled: boolean
  /** 当前可用的令牌；未启用时恒为 `null` */
  readonly token: string | null
  /** 当前令牌是否已过期（见 TOKEN_MAX_AGE_MS） */
  stale(): boolean
  /** 小组件正要求访客勾选 */
  readonly interactive: boolean
  /** 未启用，或已拿到令牌 */
  readonly ready: boolean
  /** 脚本加载、渲染或验证失败（小组件内已显示刷新提示）；换 `instance` 重新渲染后清除 */
  readonly failed: boolean
  /** 请求头：启用且有令牌时带 `x-turnstile-token` */
  headers(): Record<string, string>
  /** 用掉令牌后换新 */
  reset(): void
  /** 失败后换一个新的小组件重试 */
  retry(): void
  /** 放进表单里的小组件容器；未启用时为 `null` */
  readonly widget: ReactNode
  /** 同一个小组件，下方那一行由调用方给出：有 `problem` 时显示它（红字），否则显示 `status` */
  widgetWith(status: ReactNode, problem: string | null): ReactNode
}

/**
 * `instance`：换一个值就移除旧小组件、重新渲染一个（用于失败后在当前页重试），令牌与失败状态一并清空。
 * `action` 必填：服务端按入口核对 siteverify 返回的动作名（@xuanxue/auth 的 TURNSTILE_ACTIONS，
 * 认证接口见 AUTH_TURNSTILE_ACTIONS），传错或漏传时令牌会被拒绝。
 */
export function useTurnstile(
  siteKey: string | null,
  action: TurnstileAction,
  instance = 0,
): TurnstileState {
  const containerRef = useRef<HTMLDivElement>(null)
  const widgetIdRef = useRef<string | undefined>(undefined)
  const [token, setToken] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [interactive, setInteractive] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const issuedAt = useRef(0)

  // biome-ignore lint/correctness/useExhaustiveDependencies: instance、attempt 只用来触发重新渲染小组件
  useEffect(() => {
    if (!siteKey) return
    setToken(null)
    setFailed(false)
    setInteractive(false)
    let cancelled = false
    loadTurnstile()
      .then((api) => {
        if (cancelled || !containerRef.current) return
        // 小组件移除或重建后，迟到的回调一律不算数
        const live =
          <Args extends unknown[]>(handle: (...args: Args) => void) =>
          (...args: Args) => {
            if (!cancelled) handle(...args)
          }
        widgetIdRef.current = api.render(containerRef.current, {
          sitekey: siteKey,
          action,
          callback: live((value: string) => {
            issuedAt.current = Date.now()
            setFailed(false)
            setInteractive(false)
            setToken(value)
          }),
          'expired-callback': live(() => setToken(null)),
          'error-callback': live(() => {
            setToken(null)
            setInteractive(false)
            setFailed(true)
          }),
          'before-interactive-callback': live(() => setInteractive(true)),
          'after-interactive-callback': live(() => setInteractive(false)),
        })
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
      const id = widgetIdRef.current
      widgetIdRef.current = undefined
      if (id !== undefined) window.turnstile?.remove(id)
    }
  }, [siteKey, action, instance, attempt])

  const reset = useCallback(() => {
    setToken(null)
    const id = widgetIdRef.current
    if (id !== undefined) window.turnstile?.reset(id)
  }, [])

  const retry = useCallback(() => {
    setFailed(false)
    setAttempt((value) => value + 1)
  }, [])

  const stale = useCallback(() => Date.now() - issuedAt.current > TOKEN_MAX_AGE_MS, [])

  const headers = useCallback(
    (): Record<string, string> => (token ? { [TURNSTILE_TOKEN_HEADER]: token } : {}),
    [token],
  )

  const enabled = siteKey !== null
  const widgetWith = (status: ReactNode, problem: string | null) =>
    enabled ? (
      <div className="grid min-h-[65px] gap-1">
        <div ref={containerRef} data-testid="turnstile" />
        {/* 始终占一行，内容出现或消失时按钮不跳动 */}
        <p
          role="status"
          className={
            problem ? 'text-destructive text-body' : 'min-h-5 text-caption text-muted-foreground'
          }
        >
          {problem ?? status}
        </p>
      </div>
    ) : null
  return {
    enabled,
    token: enabled ? token : null,
    stale,
    interactive: enabled && interactive,
    ready: !enabled || token !== null,
    failed: enabled && failed,
    headers,
    reset,
    retry,
    widgetWith,
    // 提交按钮在验证完成前不可点的表单用这一个，状态行说明原因
    widget: widgetWith(
      token === null ? m.auth_human_verification_pending() : null,
      failed ? m.auth_human_verification_could_not_load_refresh_the_page() : null,
    ),
  }
}
