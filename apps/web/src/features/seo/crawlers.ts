import type { SiteId } from '@xuanxue/config'
import { templateConfig } from '../../server/template-config.ts'
import { eastEnglishStaticPage } from '../east-en/static-seo.ts'
import { isLocaleReleased, releasedSiteLocales } from '../i18n/rollout.ts'
import { localePrefix } from '../i18n/url-prefix.ts'
import { EAST_ENGLISH_COPY } from '../marketing/east-english/content.ts'
import { EAST_ENGLISH_LOCALE, EAST_ENGLISH_URL } from '../site/site.ts'
import { TOOL_ROUTES, type ToolRoute } from '../tools/registry.ts'
import type { SeoPage } from './metadata.ts'
import {
  absoluteUrl,
  alternateLinks,
  indexedPages,
  localizedPath,
  pageAlternates,
  pageSite,
  staticPage,
} from './metadata.ts'
import { isNoindexPage } from './noindex-families.ts'
import { localeOrigin, seoSiteOrigin } from './origins.ts'

export function escapeXml(text: string): string {
  return text.replace(
    /[<>&"']/g,
    (char) =>
      ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[char] ?? char,
  )
}

/** 分享页与分享卡片只供社交平台抓取（noindex），不进站点地图与 llms.txt（模板 0.4.0）。 */
export function isSharePath(path: string): boolean {
  return /^\/(?:s|share-card)(?:\/|$)/.test(path)
}

/** 站点地图与 llms.txt 只列可索引的真实页面：排除分享页、`indexable: false` 与缺少译文的回退页 */
const indexable = (pages: readonly SeoPage[]) =>
  indexedPages(pages).filter((page) => !isSharePath(page.path))

export function sitemap(
  pages: readonly SeoPage[],
  appUrl: string,
  locale?: string,
  /** 项目扩展（5b）：只列该站点的页面（同一语言在两站各有页面时按站点区分）；省略时不按站点筛选 */
  site?: SiteId,
): string {
  const listed = indexable(pages).filter((page) => !site || pageSite(page) === site)
  const urls = listed
    .filter((page) => !locale || page.locale === locale)
    .map((page) => {
      // hreflang 只关联真实存在译文的语言；声明了 alternates 的页面用声明的各语言地址
      const languages = listed
        .filter((other) => other.path === page.path && pageSite(other) === pageSite(page))
        .map((other) => other.locale)
      const links = alternateLinks(
        appUrl,
        page.path,
        languages,
        pageAlternates(page),
        page.locale,
        page.site,
      )
        .map(
          (link) =>
            `<xhtml:link rel="alternate" hreflang="${escapeXml(link.hrefLang)}" href="${escapeXml(link.href)}"/>`,
        )
        .join('')
      // 项目扩展：只输出正文真实更新日期（内容 frontmatter 的 updated），不用构建时间；未知或不是合法日历日时省略
      const date = sitemapDate(page.lastmod)
      const lastmod = date ? `<lastmod>${date}</lastmod>` : ''
      return `<url><loc>${escapeXml(absoluteUrl(localeOrigin(page.locale, page.site), localizedPath(page.path, page.locale)))}</loc>${lastmod}${links}</url>`
    })
    .join('')
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${urls}</urlset>`
}

/**
 * 东方站根路径英文（5b）发布前，东方站 en 子图只有英文入口页（D5），不按页面清单生成。
 * 子图路由与站点地图索引共用这一判断。
 */
export function isEastEnglishEntrySitemap(site: SiteId, locale: string): boolean {
  return (
    site === 'east' &&
    locale === EAST_ENGLISH_LOCALE &&
    !releasedSiteLocales('east', templateConfig).includes(EAST_ENGLISH_LOCALE)
  )
}

/**
 * 站点地图日期：取前 10 位，必须是真实存在的日历日（YYYY-MM-DD，`2027-02-31` 这类不算），否则返回 undefined。
 * 根索引与子图共用，保证两边对同一页面的日期取舍一致。
 */
export function sitemapDate(value: string | undefined): string | undefined {
  const date = value?.slice(0, 10)
  const match = date && /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!match) return undefined
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const parsed = new Date(Date.UTC(year, month - 1, day))
  return parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
    ? date
    : undefined
}

/**
 * 每份子图里最新的正文更新日期（按语言一次分组），与 sitemap() 列出的页面同一筛选；
 * 子图没有合法日期时该语言不在结果里。只列英文入口页的东方站 en 子图（D5）不带日期。
 */
export function sitemapLastmods(pages: readonly SeoPage[], site: SiteId): Map<string, string> {
  const latest = new Map<string, string>()
  for (const page of indexable(pages)) {
    if (pageSite(page) !== site || isEastEnglishEntrySitemap(site, page.locale)) continue
    const date = sitemapDate(page.lastmod)
    const current = latest.get(page.locale)
    if (date && (!current || date > current)) latest.set(page.locale, date)
  }
  return latest
}

/**
 * 根站点地图索引：每个子图带 lastmod（子图内最新的正文更新日期），让搜索引擎知道哪些子图需要重读。
 * 日期来自内容 frontmatter（构建期生成的页面清单），不查数据库；路由传入与子图同一份按分钟复用的清单。
 */
export function sitemapIndex(site: SiteId, pages: readonly SeoPage[]): string {
  const dates = sitemapLastmods(pages, site)
  const urls = sitemapLocales(site)
    .map((locale) => {
      const lastmod = dates.get(locale)
      return `<sitemap><loc>${escapeXml(absoluteUrl(seoSiteOrigin(site), `/sitemap/${locale.toLowerCase()}.xml`))}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</sitemap>`
    })
    .join('')
  return `<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</sitemapindex>`
}

/**
 * 站点地图索引中的子图语言；东方站另有只含英文入口页的 en 子图（D5）。
 * 只列已发布语言（features/i18n/rollout.ts，openspec add-locales-eu-ja 决策 5），未发布语言的子图返回 404。
 */
export function sitemapLocales(site: SiteId): string[] {
  const { enabled, defaultLocale, locales } = templateConfig.i18n
  const own: string[] = releasedSiteLocales(site, templateConfig).filter(
    (locale) => enabled || locale === defaultLocale,
  )
  if (
    site === 'east' &&
    enabled &&
    locales.some((locale) => locale === EAST_ENGLISH_LOCALE) &&
    !own.includes(EAST_ENGLISH_LOCALE)
  )
    own.push(EAST_ENGLISH_LOCALE)
  return own
}
/**
 * 显式允许的 AI 爬虫（product-improve-ai-content D10）。爬虫命中自己名字的分组后会忽略 `*` 分组，
 * 所以每组都重复私有路径的 Disallow；`Allow: /` 比 Disallow 短，按最长匹配仍禁止私有路径。
 */
export const AI_CRAWLERS = [
  'GPTBot',
  'OAI-SearchBot',
  'ChatGPT-User',
  'ClaudeBot',
  'anthropic-ai',
  'Google-Extended',
  'PerplexityBot',
] as const

/**
 * 项目扩展：按站点输出（appUrl 为该站点的 SEO origin，未知 Host 全站禁止）；
 * 模板 0.11.0 的插件站点地图（PluginWebEntry.sitemaps）按同一站点 origin 解析，并与 /sitemap.xml 去重。
 */
export function robots(appUrl: string, known = true, sitemaps: readonly string[] = []): string {
  if (!known) return 'User-agent: *\nDisallow: /\n'

  const prefixes = [
    '',
    // 未发布语言不写进 robots.txt（不暴露前缀；正式域名上这些前缀本来就返回 404）
    ...(templateConfig.i18n.enabled
      ? templateConfig.i18n.locales
          .filter((locale) => isLocaleReleased(locale, templateConfig))
          .map(localePrefix)
      : []),
  ]
  const sitemapUrls = new Set(
    ['/sitemap.xml', ...sitemaps].map((path) => absoluteUrl(appUrl, path)),
  )
  const rules = [
    ...prefixes.flatMap((prefix) =>
      ['/app', '/account', '/admin', '/api'].map((path) => `Disallow: ${prefix}${path}`),
    ),
    'Disallow: /*?r=',
    'Disallow: /*&r=',
    'Disallow: /_site/',
    // 社交平台抓取器需要读取分享页与卡片图片；是否收录由响应的 noindex 决定（模板 0.4.0）。
    'Allow: /share-card/',
    ...prefixes.map((prefix) => `Allow: ${prefix}/s/`),
  ]
  return [
    'User-agent: *',
    ...rules,
    ...AI_CRAWLERS.flatMap((bot) => ['', `User-agent: ${bot}`, 'Allow: /', ...rules]),
    '',
    ...Array.from(sitemapUrls, (url) => `Sitemap: ${url}`),
    '',
  ].join('\n')
}

const LOCALE_NAMES: Readonly<Record<string, string>> = {
  en: 'English',
  'zh-Hant': '繁體中文',
  'zh-Hans': '简体中文',
  ko: '한국어',
  // 第一至三期新语言（openspec add-locales-eu-ja tasks 1.8）
  ja: '日本語',
  es: 'Español',
  'pt-BR': 'Português (Brasil)',
  fr: 'Français',
  de: 'Deutsch',
  it: 'Italiano',
}

// llms.txt 的站点简介：面向 AI 检索的英文概述，与各站点实际提供的体系一致
const LLMS_INTRO: Record<SiteId, string> = {
  east: 'Free BaZi (八字, Four Pillars of Destiny) charts, Zi Wei Dou Shu (紫微斗數) charts, Korean Manseryeok (만세력) and Saju compatibility, and tarot spreads in Traditional Chinese, Simplified Chinese, Korean, Japanese and English. Free tools calculate by traditional rules in the visitor’s browser; results are for reference and self-reflection, not predictions. Optional credit packs unlock full AI-written readings based on the visitor’s own chart.',
  west: 'Free numerology and tarot tools in English and Spanish: Life Path number, numerology calculator, Life Path compatibility and tarot spreads. Free tools calculate by traditional rules in the visitor’s browser; results are for reference and self-reflection, not predictions. Optional credit packs unlock full AI-written readings based on the visitor’s own numbers and cards.',
}

// 牌义页、命理概念页与单个数字页属于参考内容，不列为核心工具
const REFERENCE_PAGE = /^(?:tarot-card-|bazi-concept-|life-path-\d)/

/**
 * `/llms.txt`（llmstxt.org 格式）：站点简介与本站各已发布语言的可索引核心工具（排除参考页与
 * `isNoindexPage` 命中的不收录页）、定价、常见问题的规范地址。未知 Host 与 robots 一致不对外提供，返回 null。
 */
export function llmsTxt(
  site: SiteId,
  known = true,
  config = templateConfig,
  tools: readonly ToolRoute[] = TOOL_ROUTES,
): string | null {
  if (!known || !config.marketing.enabled) return null
  const origin = seoSiteOrigin(site)
  const url = (path: string, locale: string) => absoluteUrl(origin, localizedPath(path, locale))
  // 只列已发布语言（rollout.ts）
  const sections = releasedSiteLocales(site, config)
    .filter((locale) => config.i18n.enabled || locale === config.i18n.defaultLocale)
    .map((locale) => {
      const seen = new Set<string>()
      const lines = tools.flatMap((tool) => {
        const path = tool.paths[locale]
        const title = tool.titles[locale]
        if (
          tool.site !== site ||
          !path ||
          !title ||
          REFERENCE_PAGE.test(tool.id) ||
          isNoindexPage(site, locale, path)
        )
          return []
        if (seen.has(path)) return []
        seen.add(path)
        const description = tool.descriptions?.[locale]
        return [`- [${title}](${url(path, locale)})${description ? `: ${description}` : ''}`]
      })
      for (const path of [
        ...(config.billing.enabled ? ['/pricing' as const] : []),
        '/faq' as const,
      ]) {
        const page =
          site === 'east' && locale === EAST_ENGLISH_LOCALE
            ? eastEnglishStaticPage(path)
            : staticPage(path, locale)
        lines.push(`- [${page.title}](${url(path, locale)}): ${page.description}`)
      }
      return [`## ${LOCALE_NAMES[locale] ?? locale}`, '', ...lines].join('\n')
    })
  // 东方站英文入口页（D5）：东方站根路径英文（5b）发布前东方站只有这一页英文
  if (
    site === 'east' &&
    config.i18n.enabled &&
    config.i18n.locales.some((l) => l === EAST_ENGLISH_LOCALE) &&
    !releasedSiteLocales(site, config).some((l) => l === EAST_ENGLISH_LOCALE)
  )
    sections.push(
      [
        `## ${LOCALE_NAMES[EAST_ENGLISH_LOCALE] ?? EAST_ENGLISH_LOCALE}`,
        '',
        `- [${EAST_ENGLISH_COPY.title}](${absoluteUrl(origin, EAST_ENGLISH_URL)}): ${EAST_ENGLISH_COPY.description}`,
      ].join('\n'),
    )
  const brand = config.sites[site].brand
  const names = [...new Set([brand.name, ...Object.values(brand.names)])].join(' / ')
  return [
    `# ${names}`,
    '',
    `> ${LLMS_INTRO[site]}`,
    '',
    ...sections.flatMap((s) => [s, '']),
    `Sitemap: ${absoluteUrl(origin, '/sitemap.xml')}`,
    '',
  ].join('\n')
}
