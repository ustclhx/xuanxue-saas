import { AppError } from '@xuanxue/shared'
import { log } from '@xuanxue/shared/log'
import { baseLocale, cookieName, isLocale, type Locale } from '../../paraglide/runtime.js'
import { paraglideMiddleware } from '../../paraglide/server.js'
import type { WebRuntime } from '../../server/runtime.ts'
import { templateConfig } from '../../server/template-config.ts'
import { isEastEnglishPath } from '../east-en/paths.ts'
import { EAST_ENGLISH_LOCALE, resolveSite } from '../site/site.ts'
import { withAdminLocale } from './admin-locale.server.ts'
import { isAppAreaPath } from './app-area.ts'
import { fromAdminPage, isAuthPagePath, PAGE_LOCALE_HEADER } from './auth-locale.ts'
import { eastDefaultLocale } from './east-home.ts'
import { entryLinkLocale } from './entry-locale.ts'
import { languageUrl, localeCookie, readCookie, usesAccountLocale } from './preference.ts'
import { isLocaleLive } from './rollout.ts'
import { readRequestSession, withSessionCache } from './session.server.ts'
import { prefixLocale } from './url-prefix.ts'

/**
 * 中间件内用修改后的 Cookie 决定语言，交给路由器的仍是原地址与原请求头。
 * 地址规范化（站点默认语言前缀与大小写不同的前缀 301，只看路径）在此之前由站点守卫按站点完成
 * （features/site/gate.ts；模板的 localeRedirect 只认全局默认语言，会把东方站预渲染的 `/en` 也跳走，项目不用）。
 * 公开页的语言只由 URL 决定，不读 Accept-Language、IP、UA 或 Cookie，也不写 Cookie。
 */
export function localizeRequest(
  request: Request,
  runtime: Pick<WebRuntime, 'db' | 'auth'>,
  next: () => Response | Promise<Response>,
): Promise<Response> {
  // 后台另有一套固定中英文的语言（admin-locale.server.ts），与下面的站点语言各自识别
  return withAdminLocale(request, () => localizeSiteRequest(request, runtime, next))
}

function localizeSiteRequest(
  request: Request,
  runtime: Pick<WebRuntime, 'db' | 'auth'>,
  next: () => Response | Promise<Response>,
): Promise<Response> {
  // 单语言构建只使用 baseLocale，不读取账号或 Cookie，也不按 URL 自动跳转。
  if (!templateConfig.i18n.enabled) return paraglideMiddleware(request, next)
  const url = new URL(request.url)
  // 认证端点可能修改会话；不读取、不缓存会话，也不改 Cookie。
  if (url.pathname.startsWith('/api/')) return paraglideMiddleware(request, next)
  const run = request.method === 'GET' ? withSessionCache : <T>(handle: () => T) => handle()
  return run(async () => {
    const source = languageUrl(request)
    let locale: Locale | undefined
    if (usesAccountLocale(source)) {
      try {
        const fresh = await readRequestSession({
          auth: runtime.auth,
          db: runtime.db,
          headers: request.headers,
        })
        locale = accountLocale(fresh.user.locale, request)
      } catch (error) {
        // 未登录（401/403）按 URL / Cookie 规则；其余错误（数据库不可达等）同样降级为无账号语言，
        // 不能让已登录访客在公开页之间导航时的 server function 失败（public-site-availability）。
        if (!(error instanceof AppError && [401, 403].includes(error.status)))
          log.warn('i18n.account_locale_read_failed', {
            code: error instanceof AppError ? error.code : undefined,
          })
        // 无账号语言时应用区按 Cookie 取语言；Cookie 是另一站的语言（旧版同域名下切换过语言、
        // 账号语言曾被同步到本站）时不能沿用，否则 `/app` 的登录跳转会生成 `/zh-hans/login` 这类
        // 本站不存在的地址。改用本站回退语言并更正 Cookie。
        // 邮件等站外链接带了本站语言时用它，并记进 Cookie（随后的登录页与登录后的应用区沿用）。
        const current = readCookie(request.headers.get('cookie') ?? '', cookieName)
        locale = linkLocale(request)
        if (!locale && current !== undefined && !ownsLocale(current, request))
          locale = siteLocale(request)
      }
    }
    const headers = new Headers(request.headers)
    if (locale) {
      const cookies = (headers.get('cookie') ?? '')
        .split(';')
        .filter((part) => !part.trim().startsWith(`${cookieName}=`))
      headers.set('cookie', [...cookies, `${cookieName}=${locale}`].join('; '))
    }
    // 此 Request 仅供语言识别；请求体只交给 next 内的原始请求消费。
    const localized = new Request(request.url, { headers, method: request.method })
    const response = await paraglideMiddleware(localized, next, { effectiveRequestUrl: source })
    if (locale) {
      // 账号语言同步给客户端水合；应用区响应不可被共享缓存。
      const result = new Response(response.body, response)
      result.headers.set('cache-control', 'private, no-store')
      // 只在页面导航（GET）时改浏览器的语言 Cookie：server function 等写入请求不改。另一标签页换了账号时，
      // 旧页面的写入会以新账号的语言作答，若在这里改 Cookie，旧页面之后的提示就变成新账号的语言（#707 第 4 轮）。
      if (
        request.method === 'GET' &&
        readCookie(request.headers.get('cookie') ?? '', cookieName) !== locale
      )
        result.headers.append('set-cookie', localeCookie(locale, url.protocol === 'https:'))
      return result
    }
    return response
  })
}

/**
 * 已登录访客的应用区语言：账号保存的语言属于本站时采用；账号没设语言（或设的不属于本站）时按访客进来的
 * 站点语言（entryLocale），再按本站规则回退（siteLocale）。未登录时不用入口语言，见 localizeRequest。语言无从判断时东方站取第一个已发布语言（eastDefaultLocale，
 * 不看浏览器语言），不能落到 baseLocale（应用区没有前缀，baseLocale 按西方站英文处理）。未登记的 Host（staging / 预览）不限制站点语言。
 */
function accountLocale(saved: string | null | undefined, request: Request): Locale {
  if (isLocale(saved) && ownsLocale(saved, request)) return saved
  return entryLocale(request) ?? siteLocale(request)
}

/** 本站回退语言：东方站第一个已发布语言，西方站默认语言（未登录时更正外站语言 Cookie 也用它） */
function siteLocale(request: Request): Locale {
  const site = resolveSite(new URL(request.url).host, templateConfig)
  if (site.id === 'east') {
    const east = eastDefaultLocale(templateConfig)
    if (isLocale(east)) return east
  }
  const fallback = templateConfig.sites[site.id].defaultLocale
  return isLocale(fallback) ? fallback : baseLocale
}

/**
 * 访客进来的站点语言，依次取（都须属于本站）：
 * 1. 邮件等站外链接带的语言参数（linkLocale）；
 * 2. 地址里的语言：客户端跳转时访客所在页面的语言（PAGE_LOCALE_HEADER；后台页面的不算），整页打开时同源来源页的
 *    语言（refererLocale：语言前缀；东方站无前缀页面为英文）；
 * 3. 已有的语言记录：Paraglide 语言 Cookie（登录、注册、手动切换语言时写入，应用区响应也会同步）。
 * 都没有时返回 undefined，由调用方按本站规则回退。不读浏览器语言。
 */
function entryLocale(request: Request): Locale | undefined {
  const own = (locale: string | null | undefined): locale is Locale =>
    !!locale && isLocale(locale) && ownsLocale(locale, request)
  const link = linkLocale(request)
  if (link) return link
  const page = request.headers.get(PAGE_LOCALE_HEADER)
  if (own(page) && !fromAdminPage(request.headers.get('referer'))) return page
  const referer = refererLocale(request)
  if (own(referer)) return referer
  const cookie = readCookie(request.headers.get('cookie') ?? '', cookieName)
  return own(cookie) ? cookie : undefined
}

/** 本次打开的应用区地址带的语言参数（entry-locale.ts）；不属于本站的忽略 */
function linkLocale(request: Request): Locale | undefined {
  const locale = entryLinkLocale(new URL(request.url))
  return isLocale(locale) && ownsLocale(locale, request) ? locale : undefined
}

/**
 * 同源、非应用区来源页的语言（是否属于本站由调用方判断）：路径第一段恰好是语言前缀时取该语言；
 * 东方站没有前缀的英文页面（英文首页、东方站英文页面、英文认证页）为英文。其余情况（西方站与未登记的 Host
 * 上没有前缀、前缀不认识）返回 undefined，交给下一级（Cookie）。
 */
function refererLocale(request: Request): string | undefined {
  const referer = request.headers.get('referer')
  if (!referer) return undefined
  try {
    const source = new URL(referer)
    const url = new URL(request.url)
    if (source.origin !== url.origin || isAppAreaPath(source.pathname)) return undefined
    const prefixed = prefixLocale(source.pathname, templateConfig.i18n.locales)
    if (prefixed !== undefined) return prefixed
    const site = resolveSite(url.host, templateConfig)
    const path = source.pathname.replace(/(.)\/+$/, '$1')
    const english =
      path === '/' || isEastEnglishPath(path) || isAuthPagePath(path, templateConfig.i18n.locales)
    return site.known && site.id === 'east' && english ? EAST_ENGLISH_LOCALE : undefined
  } catch {
    return undefined
  }
}

/**
 * 语言属于请求 Host 对应的站点；未登记的 Host 接受全部已配置语言。
 * 正式域名上未发布的语言（rollout.ts）不作为应用区语言。
 */
function ownsLocale(locale: string, request: Request): boolean {
  const { host } = new URL(request.url)
  const site = resolveSite(host, templateConfig)
  const own: readonly string[] = templateConfig.sites[site.id].locales
  return (
    isLocale(locale) &&
    (!site.known || own.includes(locale)) &&
    isLocaleLive(locale, host, templateConfig)
  )
}
