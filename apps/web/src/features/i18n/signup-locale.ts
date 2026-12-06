import { resolveSite, type SitesConfig } from '../site/site.ts'
import { isAppAreaPath } from './app-area.ts'
import { prefixLocale } from './url-prefix.ts'

/**
 * 注册时记入账号的语言：发起注册的页面（注册 / 登录页）所在语言。应用区按账号语言显示
 * （request.server.ts），账号没有语言时东方站一律落到繁中，所以要在建账号时记下入口语言，
 * 之后用户在账户设置里改的语言照常覆盖它。
 * `pages` 按优先顺序给出发起页地址（可为站内相对路径）；跨站、应用区与解析不出的地址跳过，
 * 无前缀路径取本站默认语言（东方站没有无前缀语言，跳过）。`owns` 判断语言属于本站且已开放。
 */
export function signupPageLocale(input: {
  readonly requestUrl: string
  /** 注册请求自带的语言：与入口推断的语言同样只认本站已开放的，否则改按入口页 */
  readonly explicit?: string | undefined
  readonly pages: readonly (string | null | undefined)[]
  readonly config: SitesConfig
  readonly owns: (locale: string, host: string) => boolean
}): string | undefined {
  const request = new URL(input.requestUrl)
  const site = resolveSite(request.host, input.config)
  if (input.explicit && input.owns(input.explicit, request.host)) return input.explicit
  for (const page of input.pages) {
    if (!page) continue
    let url: URL
    try {
      url = new URL(page, request.origin)
    } catch {
      continue
    }
    if (url.origin !== request.origin || isAppAreaPath(url.pathname)) continue
    const locale =
      prefixLocale(url.pathname, input.config.i18n.locales) ??
      input.config.sites[site.id].defaultLocale
    if (locale && input.owns(locale, request.host)) return locale
  }
  return undefined
}
