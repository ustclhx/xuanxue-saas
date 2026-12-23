import type { SiteId } from '@xuanxue/config'
import { resolveSite, type SitesConfig, siteNavLocale, siteServesLocale } from '../site/site.ts'
import { isAppAreaPath } from './app-area.ts'
import { eastDefaultLocale } from './east-home.ts'
import { entryLinkLocale } from './entry-locale.ts'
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

/** 同源来源页是后台页面：此时页面语言是后台界面语言（固定中英文），不能当成访客的前台语言 */
export function fromAdminPage(referer: string | null): boolean {
  if (!referer) return false
  try {
    const { pathname } = new URL(referer)
    return pathname === '/admin' || pathname.startsWith('/admin/')
  } catch {
    return false
  }
}

/** 认证页地址：本站提供该语言时带其前缀，其余（没有语言、另一站的语言、英文）为无前缀的英文页面 */
export function authPagePath(
  path: AuthPagePath,
  locale: string | null,
  site: SiteId,
  config: SitesConfig,
): string {
  return locale !== null &&
    locale !== config.i18n.defaultLocale &&
    siteServesLocale(site, locale, config)
    ? `${localePrefix(locale)}${path}`
    : path
}

/**
 * 只有域名的 Referer（带查询串的首页不算，那是完整来源）：可能是首页，也可能是把来源收紧到域名的带令牌页面（重置密码、邀请、解锁回跳等，
 * features/analytics/referrer-policy.ts），看不出页面语言。访客有语言记录（登录、注册或手动切换时写入）时以记录为准。
 */
export function isBareReferer(referer: string | null): boolean {
  if (referer === null || !URL.canParse(referer)) return false
  const { pathname, search } = new URL(referer)
  return pathname === '/' && !search
}

/**
 * 服务端（会话中间件等）把未登录访客转到登录页的地址：保留访客当前所在页面的语言与站点。
 * 语言依次取（只认本站登记的语言）：
 * - 邮件进入个人空间、账户页时带的语言参数（entryLinkLocale，只认 /app、/account）；
 * - 客户端跳转时，访客所在页面的语言（PAGE_LOCALE_HEADER；后台页面的不算，那是后台界面语言）；
 * - 整页请求时没有该请求头，按 Referer 的语言前缀（无前缀为英文：两站无前缀地址都是英文页面）；
 *   只有域名的 Referer 排在语言 Cookie 之后（{@link isBareReferer}）；
 * - 本次请求本身是公开页面（服务端渲染公开页时调用）时，用本次请求解析出的语言 `currentLocale`；
 * - 语言 Cookie：登录、注册或手动切换语言时写入，应用区响应也会同步；
 * - 以上都没有时，按本站规则回退 `currentLocale`：东方站回退到英文时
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
  /** 语言 Cookie（Paraglide）的值 */
  cookieLocale: string | undefined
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
  const bareReferer = isBareReferer(input.referer)
  if (config.i18n.enabled) {
    const page = [
      entryLinkLocale(request),
      fromAdminPage(input.referer) ? undefined : (input.pageLocale ?? undefined),
      bareReferer ? undefined : fromReferer(),
      fromRequest,
      input.cookieLocale,
      fromReferer(),
    ].find(serves)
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
