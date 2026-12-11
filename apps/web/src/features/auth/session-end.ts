import { isRedirect } from '@tanstack/react-router'
import { m } from '../../paraglide/messages.js'
import { type Locale, localizeHref } from '../../paraglide/runtime.js'

/** 会话中间件给被封禁用户的登录页地址带的 `error`（server/middleware.ts）；登录页按同一个错误码显示封禁提示 */
export const BANNED_ERROR = 'USER_BANNED'

/** 会话中间件转登录页的跳转（loginRedirect 生成）：整页加载、目标是登录页 */
export function isLoginRedirect(error: unknown): boolean {
  if (!isRedirect(error) || !error.options.href) return false
  return new URL(error.options.href, 'http://x').pathname.endsWith('/login')
}

/**
 * 按钮里直接调用写数据的 server function，又用 catch 显示「失败，请重试」时，先把错误交给这里：
 * 会话失效或封禁时服务端抛的是转登录页的跳转，路由只处理 loader 里的跳转，被 catch 接住后页面不会动。
 * - 会话失效：整页转到登录页（按 `locale`，即本页渲染时的语言），登录后回到本页同一节；返回跳转前显示的提示；
 * - 封禁：留在本页，返回封禁提示；
 * - 其他错误返回 null，由调用方显示自己的失败提示。
 * 调用处不能漏（session-end.scan.test.ts 检查）。
 */
export function sessionEndMessage(error: unknown, locale: Locale): string | null {
  if (!isRedirect(error) || !isLoginRedirect(error)) return null
  const target = new URL(error.options.href ?? '', window.location.origin)
  if (target.searchParams.get('error') === BANNED_ERROR)
    return m.account_errors_user_banned({}, { locale })
  // 回跳地址不收片段（site/return-path.ts），编进去整条会作废；片段留在登录页地址末尾，登录后由 signInCallbackURL 接回
  const { pathname, search, hash } = window.location
  const login = localizeHref(`/login?redirect=${encodeURIComponent(`${pathname}${search}`)}`, {
    locale,
  })
  window.location.assign(`${login}${hash}`)
  return m.account_errors_session_required({}, { locale })
}
