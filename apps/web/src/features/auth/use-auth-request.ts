import { useCallback, useState } from 'react'
import { getLocale } from '../../paraglide/runtime.js'
import { rememberLocale } from '../i18n/preference.ts'
import { AUTH_ERROR_MESSAGES, type AuthErrorLike, authErrorMessage } from './errors.ts'
import type { TurnstileState } from './turnstile.tsx'

type AuthResult<T> = { data: T | null; error: AuthErrorLike | null }

/**
 * 调用受 Turnstile 保护的认证接口：没有令牌时不发请求；请求带上 `x-turnstile-token`，
 * 结束后（无论成败）换新令牌；失败时按错误码给出提示文案。
 * 提交时记下当前页面的语言，登录后进应用区（地址不带语言）沿用。
 * 返回接口的 data，失败返回 `null`（错误文案在 `error` 中）；要按错误码另作处理时传 `onError`。
 * `initialError`：进入表单时就显示的提示，提交后清除。
 */
export function useAuthRequest(turnstile: TurnstileState, initialError: string | null = null) {
  const [error, setError] = useState<string | null>(initialError)
  // 接口返回的原始错误（错误码 / 状态），供需要按错误类型调整展示的表单使用（如登录失败的两站账户提示）
  const [failure, setFailure] = useState<AuthErrorLike | null>(null)

  const run = useCallback(
    async <T>(
      request: (headers: Record<string, string>) => Promise<AuthResult<T>>,
      onError?: (error: AuthErrorLike) => void,
    ) => {
      if (!turnstile.ready) {
        setError(AUTH_ERROR_MESSAGES.TURNSTILE_PENDING)
        return null
      }
      setError(null)
      setFailure(null)
      rememberLocale(getLocale())
      try {
        const result = await request(turnstile.headers())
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
        if (turnstile.enabled) turnstile.reset()
      }
    },
    [turnstile],
  )

  return { error, failure, setError, run }
}
