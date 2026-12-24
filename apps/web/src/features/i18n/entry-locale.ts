/**
 * 进入应用区的链接带的语言参数：应用区地址没有语言前缀，整页打开时服务端也看不到访客从哪一页来（来源只带域名），
 * 邮件、公开页面上的链接（app-area-link.tsx）都靠它。
 * 只影响这次进入并记进语言 Cookie，不改账号保存的语言；服务端只接受本站的语言（request.server.ts、auth-locale.ts）。
 * 单独成模块、不引用运行时，邮件与浏览器端共用。
 */
export const ENTRY_LOCALE_PARAM = 'lang'

/**
 * 只有应用区页面（个人空间与账户页）认这个参数；后台、认证页、公开页面的地址
 * 带了也不理会，避免拿一个链接改掉别人在这些页面上的语言。
 */
export function entryLinkLocale(url: URL): string | undefined {
  const path = url.pathname
  const entry = ['/app', '/account'].some((p) => path === p || path.startsWith(`${p}/`))
  return entry ? (url.searchParams.get(ENTRY_LOCALE_PARAM) ?? undefined) : undefined
}

/** 给应用区地址（站内路径）加上语言参数，保留原有查询参数与片段（参数要写在 `#` 前面） */
export function withEntryLocale(path: string, locale: string): string {
  const at = path.indexOf('#')
  const page = at < 0 ? path : path.slice(0, at)
  const fragment = at < 0 ? '' : path.slice(at)
  return `${page}${page.includes('?') ? '&' : '?'}${ENTRY_LOCALE_PARAM}=${locale}${fragment}`
}
