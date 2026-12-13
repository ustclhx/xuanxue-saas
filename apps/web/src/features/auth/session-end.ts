import { isRedirect } from '@tanstack/react-router'
import { ACCOUNT_SWITCHED } from '@xuanxue/auth/account-user'
import { m } from '../../paraglide/messages.js'
import { type Locale, localizeHref } from '../../paraglide/runtime.js'
import { templateConfig } from '../../server/template-config.ts'
import { isAppAreaPath } from '../i18n/app-area.ts'

/** 会话中间件给被封禁用户的登录页地址带的 `error`（server/middleware.ts）；登录页按同一个错误码显示封禁提示 */
export const BANNED_ERROR = 'USER_BANNED'

/** 会话中间件转登录页的跳转（loginRedirect 生成）：整页加载、目标是登录页 */
export function isLoginRedirect(error: unknown): boolean {
  if (!isRedirect(error) || !error.options.href) return false
  return new URL(error.options.href, 'http://x').pathname.endsWith('/login')
}

/**
 * 离开这一页会不会丢掉用户刚填的内容或结果。个人空间与帐户页的内容存在账号里，登录回来还在；公开页（排盘、数字命理等）
 * 的输入与结果只在本页，或在不随登录回跳带出去的 `#r=` 片段里（含出生信息），离开就没了。
 * 用户可在另一标签页重新登录，回来再点一次即可。
 */
const losesInput = (pathname: string) => !isAppAreaPath(pathname)

/**
 * 按钮里直接调用写数据的 server function，又用 catch 显示「失败，请重试」时，先把错误交给这里：
 * 会话失效或封禁时服务端抛的是转登录页的跳转，路由只处理 loader 里的跳转，被 catch 接住后页面不会动。
 * - 会话失效：个人空间与帐户页整页转到登录页（按 `locale`，即本页渲染时的语言），登录后回到本页同一节，
 *   返回跳转前显示的提示；公开页留在本页，只返回提示（见 losesInput）；
 * - 封禁：留在本页，返回封禁提示；
 * - 另一标签页换了账号（server/middleware.ts 的 withAccountUser）：留在本页，返回账号已切换的提示；
 * - 其他错误返回 null，由调用方显示自己的失败提示。
 * 调用处不能漏（session-end.scan.test.ts 检查）。
 */
export function sessionEndMessage(error: unknown, locale: Locale): string | null {
  // 抛出的错误经 server function 序列化后只剩 message，withAccountUser 把错误码放在 message 里
  if (error instanceof Error && error.message === ACCOUNT_SWITCHED)
    return m.account_errors_account_switched({}, { locale })
  if (!isRedirect(error) || !isLoginRedirect(error)) return null
  const target = new URL(error.options.href ?? '', window.location.origin)
  if (target.searchParams.get('error') === BANNED_ERROR)
    return m.account_errors_user_banned({}, { locale })
  const signedOut = m.account_errors_session_required({}, { locale })
  if (losesInput(window.location.pathname)) return signedOut
  return redirectToLogin(locale)
}

/** 按本页语言与多语言开关构造登录页地址 */
export function loginHref(locale: Locale, href = '/login'): string {
  return templateConfig.i18n.enabled ? localizeHref(href, { locale }) : href
}

/** 会话失效时按本页语言整页转到登录页（登录后回到本页同一节），返回跳转前显示的提示 */
export function redirectToLogin(locale: Locale): string {
  // 回跳地址不收片段，编进去整条会作废；片段留在登录页地址末尾，登录后由 signInCallbackURL 接回
  const { pathname, search, hash } = window.location
  const login = loginHref(locale, `/login?redirect=${encodeURIComponent(`${pathname}${search}`)}`)
  window.location.assign(`${login}${hash}`)
  return m.account_errors_session_required({}, { locale })
}

