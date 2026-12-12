import type { SiteId } from '@xuanxue/config'
import { DAY_MASTER_PATHS } from '../tools/bazi/eastern-routes.ts'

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
  /** 东方站生肖配对子页（简中、韩、英各 78）；枢纽页本身仍可索引 */
  eastZodiacPair: {
    enabled: true,
    site: 'east',
    hubs: { 'zh-Hans': '/生肖配对', ko: '/띠궁합', en: '/chinese-zodiac-compatibility' },
  },
  /** 东方站英文塔罗感情子页（78）；牌义索引页 /tarot-feelings 仍可索引 */
  eastTarotFeelings: {
    enabled: true,
    site: 'east',
    hubs: { en: '/tarot-feelings' },
  },
  /**
   * 东方站日干（日主）查询入口页（ko、zh-Hant、ja、en 各一页，v0.1.89 上线，已放开收录）：
   * 关闭（false）时进站点地图与 llms.txt、输出四页互指的 hreflang（x-default 为英文页）；如需收回收录改为 true。
   */
  eastDayMaster: {
    enabled: false,
    site: 'east',
    hubs: {},
    pages: DAY_MASTER_PATHS,
  },
} as const satisfies Record<string, NoindexFamily>

/**
 * 一个页面族：各语言的枢纽页（不带语言前缀的解码后路径），子页是枢纽下一级的全部页面（`<枢纽>/<slug>`）；
 * `pages` 是按页登记的单页（各语言一个路径，页面本身 noindex，没有枢纽，正文链接不改写）。
 * 东方站英文没有语言前缀，其他语言前缀见 PUBLIC_PREFIX。
 */
interface NoindexFamily {
  readonly enabled: boolean
  readonly site: SiteId
  readonly hubs: Readonly<Record<string, string>>
  readonly pages?: Readonly<Record<string, string>>
}

export type NoindexFamilyKey = keyof typeof NOINDEX_FAMILIES

/** 东方站各语言对外地址的前缀（features/i18n/url-prefix.ts 的规则：根路径英文无前缀） */
const PUBLIC_PREFIX: Readonly<Record<string, string>> = {
  'zh-Hant': '/zh-hant',
  'zh-Hans': '/zh-hans',
  ko: '/ko',
  ja: '/ja',
  en: '',
}

function familyOf(site: SiteId, locale: string, path: string) {
  for (const family of Object.values(NOINDEX_FAMILIES) as NoindexFamily[]) {
    const hub = family.hubs[locale]
    if (family.site !== site || !hub) continue
    if (path.startsWith(`${hub}/`) && !path.slice(hub.length + 1).includes('/'))
      return { family, hub }
  }
  return undefined
}

/** 该站该语言、不带语言前缀的解码后路径是否属于已设为 noindex 的族的子页或按页登记的单页 */
export function isNoindexPage(site: SiteId, locale: string, path: string): boolean {
  if (familyOf(site, locale, path)?.family.enabled === true) return true
  return (Object.values(NOINDEX_FAMILIES) as NoindexFamily[]).some(
    (family) => family.enabled && family.site === site && family.pages?.[locale] === path,
  )
}

/** 族是否已设为 noindex：枢纽页的子页列表据此标为导航区（data-link-zone="nav"），子页的相关与系列链接据此隐藏 */
export function isNoindexFamily(key: NoindexFamilyKey): boolean {
  return NOINDEX_FAMILIES[key].enabled
}

/**
 * 可索引页正文（内容文件渲染的 HTML）里指向 noindex 子页的链接改指该族的枢纽页：站内链接检查不允许
 * 可索引页在正文与区块里链接到不可索引页（check:links 的 link-to-noindex）。族关闭时原样返回。
 */
export function indexableBodyLinks(html: string, site: SiteId, locale: string): string {
  const prefix = PUBLIC_PREFIX[locale]
  if (prefix === undefined) return html
  return html.replace(/href="([^"#?]+)"/g, (whole, href: string) => {
    let path: string
    try {
      path = decodeURI(href)
    } catch {
      return whole
    }
    if (!path.startsWith(`${prefix}/`)) return whole
    const match = familyOf(site, locale, path.slice(prefix.length))
    return match?.family.enabled ? `href="${encodeURI(`${prefix}${match.hub}`)}"` : whole
  })
}

/**
 * 声明的语言版本里去掉已设为 noindex 的子页：hreflang 不指向不可索引的页面（如东方站牌义页的英文版本是
 * as feelings 页）。只在服务端的页面清单与页面 head 中调用（seo/pages.server.ts、牌义页 head），
 * 不放进随首页入口加载的路由表；语言切换器读工具注册表，仍可切过去。
 */
export function withoutNoindexAlternates<
  T extends {
    locale: string
    site?: SiteId | undefined
    alternates?: Readonly<Record<string, string>> | undefined
  },
>(page: T, site: SiteId): T {
  if (!page.alternates) return page
  const kept = Object.entries(page.alternates).filter(
    ([locale, path]) => !isNoindexPage(site, locale, path),
  )
  return kept.length === Object.keys(page.alternates).length
    ? page
    : { ...page, alternates: Object.fromEntries(kept) }
}
