import { getLocale, localizeHref } from '../../paraglide/runtime.js'
import { templateConfig } from '../../server/template-config.ts'
import { isAppAreaPath } from '../i18n/app-area.ts'
import { withEntryLocale } from '../i18n/entry-locale.ts'
import { safeReturnPath } from '../site/return-path.ts'

// 登录后的去向（按当前站点语言）。从 auth-client 拆出：后台布局经 auth-client 登出，
// 后台闭包不能引用站点文案运行时（scripts/check-admin-copy.mjs，模板 0.17.0）。

/**
 * 登录成功后的站点首页（当前语言）。东方站没有无前缀的默认语言，首页必须带语言前缀，
 * 否则会落到入口页（specs/user-auth「登录后的去向」）。
 */
export function homePath(): string {
  return localizeHref('/', { locale: getLocale() })
}

/**
 * 登录成功后的去处：只允许本站可回跳的路径（账户中心、有效的邀请、本站公开页面），
 * 其余情况（包括回跳地址未通过校验）回到站点首页，不再默认进入 `/app`。
 */
export function signInDestination(search: string, home: string = '/'): string {
  const redirect = new URLSearchParams(search).get('redirect')
  if (
    redirect === '/account' ||
    (redirect &&
      /^\/accept-invitation\?id=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        redirect,
      ))
  )
    return redirect
  return safeReturnPath(redirect, templateConfig.i18n.locales) ?? home
}

/** 各种登录方式共用的回跳地址；回到个人空间某一页时带原地址的片段，登录方式不必各自处理 */
export function signInCallbackURL() {
  const destination = signInDestination(window.location.search, homePath())
  // 邀请页的回跳地址不带语言前缀，按登录页的语言补上（无前缀地址是英文页面）
  return destination.startsWith('/accept-invitation?')
    ? localizeHref(destination, { locale: getLocale() })
    : withPageFragment(destination, window.location.hash)
}

/** 写进邮件（验证邮箱、魔法链接）的回跳地址：可能在另一个浏览器打开，去应用区时带上当前页面的语言 */
export function emailCallbackURL() {
  const destination = signInCallbackURL()
  return isAppAreaPath(destination.split(/[?#]/)[0] ?? '')
    ? withEntryLocale(destination, getLocale())
    : destination
}

/**
 * OAuth 或魔法链接失败时回到当前登录页（保留语言前缀与 redirect，再次登录仍回到原处），Better Auth 追加 `error`。
 * 这个地址会随登录请求发给服务器：片段与成功回跳同一条规则，只在回个人空间时带，工具页的 `#r=`（含出生信息）不带。
 */
export function signInErrorCallbackURL() {
  const url = new URL(window.location.href)
  url.searchParams.delete('error')
  const destination = signInDestination(url.search)
  const keepHash = withPageFragment(destination, url.hash) !== destination
  return `${url.pathname}${url.search}${keepHash ? url.hash : ''}`
}

/** 整页跳转：让服务端以新的会话 Cookie 渲染应用区 */
export function goAfterSignIn() {
  window.location.assign(signInCallbackURL())
}

/**
 * 回到个人空间里的某一页时带上原地址的片段（`#…`）：片段不发给服务器，服务端转登录页时浏览器把它留在
 * 登录页地址上，这里接回去。只接在已校验的应用区地址后面，其他去处不带。
 */
export function withPageFragment(destination: string, hash: string): string {
  return hash.length > 1 && destination.startsWith('/app/') && !destination.includes('#')
    ? `${destination}${hash}`
    : destination
}
