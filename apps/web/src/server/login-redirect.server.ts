import { isRedirect, redirect } from '@tanstack/react-router'
import { getRequest } from '@tanstack/react-start/server'
import { planKey } from '../features/billing/plan-key.ts'
import { loginLocation, PAGE_LOCALE_HEADER } from '../features/i18n/auth-locale.ts'
import { readCookie } from '../features/i18n/preference.ts'
import { optionalString } from '../features/routing/search.ts'
import { safeReturnPath } from '../features/site/return-path.ts'
import { cookieName, getLocale } from '../paraglide/runtime.js'
import { templateConfig } from './template-config.ts'

/**
 * 跳转登录页：地址由 loginLocation 算好（保留访客当前页面的语言与站点，东方站英文页面进无前缀的英文登录页），
 * 并整页加载（reloadDocument）。客户端路由执行跳转时会按「当前所在页面」重新加语言前缀，而访客此时已在
 * 不带前缀的应用区，语言被当成英文：韩语、中文等页面的访客会落到英文登录页。
 * 服务端代码只经这里跳转登录页（server/login-redirect.test.ts 守住）。只在服务端函数与中间件的服务端部分调用，
 * 客户端打包时随之去掉。
 */
export function loginRedirect(returnTo?: string) {
  const request = getRequest()
  return redirect({
    reloadDocument: true,
    href: loginLocation({
      requestUrl: request.url,
      pageLocale: request.headers.get(PAGE_LOCALE_HEADER),
      referer: request.headers.get('referer'),
      cookieLocale: languageCookie(request.headers),
      currentLocale: getLocale(),
      returnTo,
      config: templateConfig,
    }),
  })
}

const languageCookie = (headers: Headers) => readCookie(headers.get('cookie') ?? '', cookieName)

/**
 * 第三方登录找不到授权状态（过期、重复打开回调地址）时的去处：本站登录页，Better Auth 追加 `error`。
 * 此时没有发起页，语言取登录时写下的语言 Cookie，没有就按本站规则回退。授权状态有效时仍回发起的登录页。
 */
export function authErrorUrl(request: Request): string {
  // 回调地址上的查询参数（含语言参数）来自外部，不参与选语言
  const url = new URL(request.url)
  url.search = ''
  const path = loginLocation({
    requestUrl: url.href,
    pageLocale: null,
    referer: null,
    cookieLocale: languageCookie(request.headers),
    currentLocale: templateConfig.i18n.defaultLocale,
    config: templateConfig,
  })
  return new URL(path, request.url).href
}

/**
 * 整页打开个人空间里的某一页（如邮件里的详批地址）却没登录时，登录后回到这一页。
 * 只认 `/app/…` 的整页请求；服务端函数请求（`/_serverFn`）不是访客所在的页面。地址按 safeReturnPath 校验。
 */
export function appPageReturnTo(): string | undefined {
  const url = new URL(getRequest().url)
  if (!url.pathname.startsWith('/app/')) return undefined
  return safeReturnPath(`${url.pathname}${url.search}`, templateConfig.i18n.locales)
}

/**
 * 定价页的购买入口 `/app?buy=<积分包>[&returnTo=…]` 未登录时，登录后回到这里继续结账（routes/app/index.tsx）。
 * `buy`、`returnTo` 由路由校验后作为服务端函数的参数传来，这里按同一规则再校验一次（不信任客户端），
 * 格式不符的丢弃；没有有效的 `buy` 时不加回跳。不依赖 Referer（浏览器或隐私设置可能不发送）。
 */
export function buyReturnTo(data: unknown): string | undefined {
  const input = (data ?? {}) as { buy?: unknown; returnTo?: unknown }
  const buy = planKey(input.buy)
  if (!buy) return undefined
  const search = new URLSearchParams({ buy })
  const back = optionalString(input.returnTo, 1024)
  if (back) search.set('returnTo', back)
  return `/app?${search}`
}

/** 会话中间件转登录页的跳转（loginRedirect 生成）：整页加载、目标是登录页 */
export function isLoginRedirect(error: unknown): boolean {
  if (!isRedirect(error) || !error.options.href) return false
  return new URL(error.options.href, 'http://x').pathname.endsWith('/login')
}
