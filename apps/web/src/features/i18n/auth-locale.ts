import { resolveSite, type SitesConfig, siteNavLocale, siteServesLocale } from '../site/site.ts'
import { isAppAreaPath } from './app-area.ts'
import { eastDefaultLocale } from './east-home.ts'
import { localePrefix, prefixLocale } from './url-prefix.ts'

/** 没有语言前缀时也可访问的认证页（specs/i18n「认证页首次访问」） */
export const AUTH_PAGE_PATHS = [
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/accept-invitation',
] as const

export type AuthPagePath = (typeof AUTH_PAGE_PATHS)[number]

/** 认证页（含任意语言前缀与查询参数）：响应带 noindex（specs/seo「认证页不进索引」） */
export function isAuthPagePath(pathname: string, locales: readonly string[]): boolean {
  const locale = prefixLocale(pathname, locales)
  const rest = locale === undefined ? pathname : pathname.slice(localePrefix(locale).length) || '/'
  return (AUTH_PAGE_PATHS as readonly string[]).includes(rest.replace(/\/+$/, '') || '/')
}

/**
 * 服务端函数请求里访客所在页面的语言（src/start.ts 的 serverFns.fetch 读 <html lang> 写入）。客户端跳转时
 * 地址栏已切到目标地址，<html lang> 要等新页面渲染才更新，所以此时仍是访客原来所在页面的语言。
 */
export const PAGE_LOCALE_HEADER = 'x-page-lang'

/**
 * 服务端（会话中间件等）把未登录访客转到登录页的地址：保留访客当前所在页面的语言与站点。
 * 语言依次取（只认本站登记的语言）：
 * - 客户端跳转时，访客所在页面的语言（PAGE_LOCALE_HEADER）；
 * - 整页请求时没有该请求头，按 Referer 的语言前缀（无前缀为英文：两站无前缀地址都是英文页面）；
 * - 本次请求本身是公开页面（服务端渲染公开页时调用）时，用本次请求解析出的语言 `currentLocale`；
 * - 以上都没有（Referer 缺失、跨站或在应用区）时，按本站规则回退 `currentLocale`：东方站回退到英文时
 *   改用东方站默认语言（繁体中文），与应用区语言无从判断时的回退一致（request.server.ts siteLocale）。
 * 东方站英文认证页在无前缀地址（`/login`），与西方站同形，按请求 Host 渲染东方站品牌。
 * 返回带语言前缀的完整路径，供 `redirect({ href })` 使用：客户端导航中 href 原样使用，不再经过语言改写。
 */
export function loginLocation(input: {
  requestUrl: string
  /** PAGE_LOCALE_HEADER 的值 */
  pageLocale: string | null
  /** 整页请求的 Referer */
  referer: string | null
  currentLocale: string
  returnTo?: string | undefined
  config: SitesConfig
}): string {
  const { config } = input
  const request = new URL(input.requestUrl)
  const site = resolveSite(request.host, config)
  // 只认本站的语言（未登记的 Host，如 staging / 预览，不限制）
  const serves = (locale: string | undefined): locale is string =>
    locale !== undefined &&
    config.i18n.locales.includes(locale) &&
    (!site.known || siteServesLocale(site.id, locale, config))
  let locale = input.currentLocale
  // 本次请求是公开页面本身（不是应用区或服务端函数）：它的语言就是访客所在页面的语言
  const fromRequest =
    isAppAreaPath(request.pathname) || request.pathname.startsWith('/_serverFn')
      ? undefined
      : input.currentLocale
  const fromReferer = () => {
    if (!input.referer) return undefined
    try {
      const referer = new URL(input.referer)
      if (referer.origin !== request.origin || isAppAreaPath(referer.pathname)) return undefined
      return prefixLocale(referer.pathname, config.i18n.locales) ?? config.i18n.defaultLocale
    } catch {
      return undefined
    }
  }
  if (config.i18n.enabled) {
    const page = [input.pageLocale ?? undefined, fromReferer(), fromRequest].find(serves)
    if (page) locale = page
    else if (site.known) {
      locale = siteNavLocale(site.id, locale, config)
      if (site.id === 'east' && locale === config.i18n.defaultLocale)
        locale = eastDefaultLocale(config)
    }
  }
  const query = input.returnTo ? `?redirect=${encodeURIComponent(input.returnTo)}` : ''
  const prefix =
    !config.i18n.enabled || locale === config.i18n.defaultLocale ? '' : localePrefix(locale)
  return `${prefix}/login${query}`
}
