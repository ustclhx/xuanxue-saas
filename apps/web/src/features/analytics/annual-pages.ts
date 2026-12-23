/**
 * 两站全部语言的年度报告页地址（带语言前缀，未编码），内容构建（content-collections.ts）据此给正文里的链接加
 * `data-annual-entry`。本文件会随内容配置在构建期单独打包，不引用其他模块；
 * 与各页 paths.ts 是否一致由 annual-entry.test.ts 核对，新增语言或换地址时测试会指出缺哪一个。
 */
export const ANNUAL_PAGE_HREFS: readonly string[] = [
  '/bazi-2027',
  '/zh-hans/2027流年',
  '/zh-hant/2027流年',
  '/ko/2027-신년-사주',
  '/ja/年間運勢',
  '/yearly-forecast',
  '/es/pronostico-anual',
]

/** 站内链接是否指向年度报告页（编码与否、带不带查询串都认） */
export function isAnnualPageHref(href: string | undefined): boolean {
  if (!href?.startsWith('/')) return false
  const path = href.replace(/[?#].*$/, '')
  try {
    return ANNUAL_PAGE_HREFS.includes(decodeURI(path))
  } catch {
    return false
  }
}
