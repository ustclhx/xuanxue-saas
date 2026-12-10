/**
 * 站外链接（邮件等）打开应用区时带的语言参数：应用区地址没有语言前缀，换一个浏览器打开时别无线索。
 * 只影响这次进入并记进语言 Cookie，不改账号保存的语言；服务端只接受本站的语言（request.server.ts、auth-locale.ts）。
 * 单独成模块、不引用运行时，邮件与浏览器端共用。
 */
export const ENTRY_LOCALE_PARAM = 'lang'

/** 给应用区地址（站内路径）加上语言参数，保留原有查询参数 */
export function withEntryLocale(path: string, locale: string): string {
  return `${path}${path.includes('?') ? '&' : '?'}${ENTRY_LOCALE_PARAM}=${locale}`
}
