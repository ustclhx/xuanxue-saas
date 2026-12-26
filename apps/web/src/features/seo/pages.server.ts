import type { SiteId } from '@xuanxue/config'
import {
  allAngelNumbers,
  allCompats,
  allConcepts,
  allDocs,
  allGuides,
  allLegalPages,
  allMoons,
  allNatalCharts,
  allNumerologies,
  allPersonalYears,
  allPosts,
  allRetrogradeCalendars,
  allTarotFeelings,
  allTarotSpreads,
  allTarots,
  allTarotYears,
  allTojeongs,
  allWesternZodiacs,
  allYearlies,
  allZodiacPairs,
  allZodiacs,
} from '../../server/content-store.ts'
import { templateConfig } from '../../server/template-config.ts'
import { compatSeoPages } from '../east-content/compat/seo-pages.ts'
import { eastContentRouteOf } from '../east-content/routes.ts'
import { yearlySeoPages } from '../east-content/yearly/seo-pages.ts'
import { zodiacSeoPages } from '../east-content/zodiac/seo-pages.ts'
import { zodiacPairSeoPages } from '../east-content/zodiac-pair/seo-pages.ts'
import { tarotFeelingsSeoPages } from '../east-en/seo-pages.ts'
import { siteOfLocale } from '../site/site.ts'
import { conceptPagePath } from '../tools/bazi/concepts.ts'
import { numerologySeoPages } from '../tools/numerology/routes.ts'
import { tarotLocalizedSeoPages, tarotMeaningSeoPages } from '../tools/tarot/meaning-routes.ts'
import { angelSeoPages } from '../west-content/angel-numbers/seo-pages.ts'
import { westContentRouteOf } from '../west-content/routes.ts'
import { westernZodiacSeoPages } from '../west-content/zodiac/seo-pages.ts'
import { pageSite, type SeoPage } from './metadata.ts'
import { isNoindexPage, withoutNoindexAlternates } from './noindex-families.ts'
import { type PageLinks, pageLinks } from './page-links.ts'
import { publicPages } from './pages.ts'

type DatedEntry = { readonly locale: string; readonly key?: string; readonly updated?: string }

/** 经工具注册表进入清单的内容页：按内容路由映射找到原文，取 frontmatter 的 updated 作 lastmod */
const WEST_REGISTRY_CONTENT: Readonly<Record<string, readonly DatedEntry[]>> = {
  moon: allMoons,
  'tarot-spreads': allTarotSpreads,
  'personal-year': allPersonalYears,
  'tarot-year': allTarotYears,
  'natal-chart': allNatalCharts,
  'retrograde-calendar': allRetrogradeCalendars,
}

function registryLastmod(page: SeoPage): string | undefined {
  const west = westContentRouteOf(page.locale, page.path)
  if (west)
    return WEST_REGISTRY_CONTENT[west.collection]?.find(
      (entry) => entry.locale === west.locale && entry.key === west.id,
    )?.updated
  const east = eastContentRouteOf(page.locale, page.path)
  if (east?.collection === 'tojeong')
    return allTojeongs.find((entry) => entry.locale === east.locale)?.updated
  // 命理概念页（`/八字/<slug>`、`/사주/<slug>`）不在内容路由映射中，按概念页地址对照
  return allConcepts.find(
    (entry) => entry.locale === page.locale && conceptPagePath(entry) === page.path,
  )?.updated
}

export function getPublicPages(site?: SiteId) {
  return withRegistryLastmod(
    publicPages(
      {
        posts: allPosts,
        legal: allLegalPages,
        docs: allDocs,
        guides: allGuides,
        toolPages: [
          ...numerologySeoPages(allNumerologies),
          ...tarotMeaningSeoPages(allTarots).map((page) =>
            withoutNoindexAlternates(page, pageSite(page)),
          ),
          ...tarotLocalizedSeoPages(),
          // 东方站根路径英文的 as feelings 牌页（5b）
          ...tarotFeelingsSeoPages(allTarotFeelings),
          // 东方站生肖枢纽与子页（content-growth-phase2 第 4 组）
          ...zodiacSeoPages(allZodiacs),
          // 西方站星座枢纽、档案、配对总表与配对页（content-growth-v2-tools 第 20 组）
          ...westernZodiacSeoPages(allWesternZodiacs),
          // 东方站 2027 年度枢纽与年度生肖页（content-growth-v2-tools 第 8 组）
          ...yearlySeoPages(allYearlies),
          // 合盘工具页正文与关系场景页（content-growth-v2-tools 第 13 组）
          ...compatSeoPages(allCompats),
          // 东方站生肖配对总表与配对页（content-growth-v2-tools 第 16 组）
          ...zodiacPairSeoPages(allZodiacPairs),
          // 西方站 angel numbers 枢纽与数字页（content-growth-v2-tools 第 26 组）
          ...angelSeoPages(allAngelNumbers),
        ],
      },
      new Date(),
      templateConfig,
      site,
    ),
  )
}

/**
 * 经工具注册表进入清单的页面补 lastmod；按页登记且启用了 noindex 的单页（seo/noindex-families.ts 的
 * `pages`，如日干查询入口页启用时）在这里标为不可索引，不进站点地图（`llms.txt` 另在 crawlers.ts
 * 用 `isNoindexPage` 过滤工具注册表）
 */
function withRegistryLastmod(pages: SeoPage[]): SeoPage[] {
  return pages.map((entry) => {
    const page =
      entry.indexable === undefined && isNoindexPage(pageSite(entry), entry.locale, entry.path)
        ? { ...entry, indexable: false }
        : entry
    if (page.lastmod) return page
    const lastmod = registryLastmod(page)
    return lastmod ? { ...page, lastmod } : page
  })
}

// 内链区块与站点地图按请求计算：清单在同一分钟内复用，定时发布的文章最多延迟一分钟出现
let cached: { minute: number; pages: SeoPage[] } | null = null
export function currentPages(): SeoPage[] {
  const minute = Math.floor(Date.now() / 60_000)
  if (cached?.minute !== minute) cached = { minute, pages: getPublicPages() }
  return cached.pages
}

/**
 * 页面的面包屑、系列、相关与同组链接（openspec seo-internal-linking 3.1–3.3），只在 server function 中调用，
 * 页面清单不进入客户端包。`fallbackParent` 用于清单之外仍可访问的页面（开发环境的草稿）。
 */
// 博客等内容页只属于语言的归属站点：排除另一站点的同语言页面（东方站根路径英文，5b）
const ownerPages = () =>
  currentPages().filter((page) => pageSite(page) === siteOfLocale(page.locale, templateConfig))

export function getPageLinks(
  path: string,
  locale: string,
  fallbackParent?: string,
  /** 指定站点时取该站点的页面（东方站根路径英文的内容页，content-growth-v2-tools 第 11 组） */
  site?: SiteId,
): PageLinks {
  const pages = site ? currentPages().filter((page) => pageSite(page) === site) : ownerPages()
  return pageLinks(pages, path, locale, templateConfig.seo.linking, fallbackParent)
}

/** 公开页面清单中的一页（不带语言前缀的 path），用于由清单生成的页面（如 hub 分页）输出 head */
export function getPublicPage(path: string, locale: string): SeoPage | undefined {
  return ownerPages().find((page) => page.path === path && page.locale === locale)
}
