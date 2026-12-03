import type { SiteId } from '@xuanxue/config'

/**
 * 按页面族设为 noindex（2026-12-03 主人决定，两站曝光排查后的保守方案；材料见 page-pruning/options.md）：
 * 只在东方站，页面照常能打开，不删、不合并、不跳转。`enabled: true` 的族：子页输出 `noindex, follow`、移出
 * 站点地图与 llms.txt、不输出 hreflang，也不被别的页面列为 hreflang（语言切换器照旧可以切过去），不作为站内
 * 链接区块（同组、相关）的目标；枢纽页仍可索引，页面正文里的普通入口保留。
 *
 * 撤回：把对应族的 `enabled` 改为 false 并发版，其余逻辑不用改（步骤见 features/seo/README.md「按页面族 noindex」）。
 * 清单里不可索引的页面必须恰好是这里匹配到的页面，由 seo/noindex-families.test.ts 守住。
 */
export const NOINDEX_FAMILIES = {
  /** 东方站生肖配对子页（简中、韩、英各 78）；枢纽页 /zh-hans/生肖配对、/ko/띠궁합、/chinese-zodiac-compatibility 不在内 */
  eastZodiacPair: {
    enabled: true,
    site: 'east',
    paths: {
      'zh-Hans': /^\/生肖配对\/[^/]+$/,
      ko: /^\/띠궁합\/[^/]+$/,
      en: /^\/chinese-zodiac-compatibility\/[^/]+$/,
    },
  },
  /** 东方站英文塔罗感情子页（78）；牌义索引页 /tarot-feelings 不在内 */
  eastTarotFeelings: {
    enabled: true,
    site: 'east',
    paths: { en: /^\/tarot-feelings\/[^/]+$/ },
  },
} as const satisfies Record<
  string,
  { enabled: boolean; site: SiteId; paths: Readonly<Record<string, RegExp>> }
>

/** 该站该语言、不带语言前缀的解码后路径是否属于已设为 noindex 的族 */
export function isNoindexPage(site: SiteId, locale: string, path: string): boolean {
  return Object.values(NOINDEX_FAMILIES).some(
    (family) =>
      family.enabled &&
      family.site === site &&
      (family.paths as Readonly<Record<string, RegExp>>)[locale]?.test(path) === true,
  )
}
