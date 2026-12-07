import { describe, expect, it, vi } from 'vitest'
import { sitemap, sitemapDate, sitemapIndex, sitemapLastmods, sitemapLocales } from './crawlers.ts'
import { getPublicPages } from './pages.server.ts'

// 生成的内容集合（typecheck / build 前生成）整体替换虚拟模块，与构建时的清单相同
vi.mock('content-collections', async () => {
  const { readdirSync, readFileSync } = await import('node:fs')
  const dir = new URL('../../../.content-collections/generated/', import.meta.url)
  return Object.fromEntries(
    readdirSync(dir)
      .filter((file) => /^all\w+\.js$/.test(file))
      .map((file) => [
        file.replace(/\.js$/, ''),
        JSON.parse(
          readFileSync(new URL(file, dir), 'utf8')
            .replace(/^\s*export default\s*/, '')
            .trim()
            .replace(/;$/, ''),
        ),
      ]),
  )
})

// 审查第 1 轮回归：经工具注册表进入清单的内容页（命理概念、토정비결、月相、主题牌阵、个人年数、本命盘、
// 逆行日历）也要带原文 frontmatter 的 updated，不能只有内容集合 seo-pages 的页面才有
describe('注册表内容页的 lastmod', () => {
  const pages = getPublicPages()
  const lastmodOf = (locale: string, path: string) =>
    pages.find((page) => page.locale === locale && page.path === path)?.lastmod

  it.each([
    ['ko', '/사주/일주'],
    ['ko', '/토정비결'],
    ['en', '/moon-calendar/january'],
    ['en', '/tarot/love'],
    ['en', '/personal-year-number/1'],
    ['es', '/ano-personal/1'],
    ['en', '/birth-chart'],
    ['en', '/retrograde-calendar'],
  ])('%s %s 带原文更新日期', (locale, path) => {
    expect(lastmodOf(locale, path)).toMatch(/^\d{4}-\d{2}-\d{2}/)
  })

  it('站点地图两站都输出这些日期', () => {
    expect(sitemap(pages, 'https://ganjiday.com', 'ko', 'east')).toMatch(
      /%ED%86%A0%EC%A0%95%EB%B9%84%EA%B2%B0<\/loc><lastmod>\d{4}-\d{2}-\d{2}/,
    )
    expect(sitemap(pages, 'https://arcanumber.com', 'en', 'west')).toMatch(
      /\/birth-chart<\/loc><lastmod>\d{4}-\d{2}-\d{2}/,
    )
  })
})

// 根站点地图索引的每个子图都要带 lastmod（子图内最新的正文更新日期），否则搜索引擎不知道子图已更新。
// 根索引与子图共用 sitemapDate 的严格日历日校验。
const dates = (xml: string) =>
  [...xml.matchAll(/<lastmod>([^<]*)<\/lastmod>/g)].map((m) => m[1] ?? '')
const rootEntries = (xml: string) =>
  [
    ...xml.matchAll(
      /<sitemap><loc>[^<]*\/sitemap\/([^<]+)\.xml<\/loc>(?:<lastmod>([^<]*)<\/lastmod>)?<\/sitemap>/g,
    ),
  ].map((m) => ({ file: m[1] ?? '', lastmod: m[2] }))

describe('站点地图日期校验', () => {
  it.each([
    ['2026-11-24', '2026-11-24'],
    ['2026-11-24T08:00:00Z', '2026-11-24'],
    ['2028-02-29', '2028-02-29'],
    ['2027-02-31', undefined],
    ['2027-02-29', undefined],
    ['2026-13-01', undefined],
    ['2026-11-00', undefined],
    ['2026-1-5', undefined],
    ['', undefined],
    [undefined, undefined],
  ])('%s → %s', (input, expected) => {
    expect(sitemapDate(input)).toBe(expected)
  })
})

describe('根站点地图索引的 lastmod', () => {
  const pages = getPublicPages()
  const origins = { east: 'https://ganjiday.com', west: 'https://arcanumber.com' } as const

  it.each(['east', 'west'] as const)(
    '%s 站逐语言：每个条目都有合法日期，且等于实际子图的最大日期',
    (site) => {
      const entries = rootEntries(sitemapIndex(site, pages))
      expect(entries.map((entry) => entry.file)).toEqual(
        sitemapLocales(site).map((locale) => locale.toLowerCase()),
      )
      for (const locale of sitemapLocales(site)) {
        const child = dates(sitemap(pages, origins[site], locale, site))
        // 子图里每个日期都是合法日历日
        for (const date of child) expect(sitemapDate(date), `${site} ${locale} ${date}`).toBe(date)
        const newest = [...child].sort().at(-1)
        const entry = entries.find((e) => e.file === locale.toLowerCase())
        expect(newest, `${site} ${locale} 子图没有日期`).toBeDefined()
        expect(entry?.lastmod, `${site} ${locale}`).toBe(newest)
      }
    },
  )

  const page = (path: string, locale: string, lastmod?: string, extra = {}) => ({
    path,
    locale,
    title: path,
    description: path,
    ...(lastmod !== undefined && { lastmod }),
    ...extra,
  })

  it('缺失与非法日期不计入，也不输出到子图；全都没有时条目不带 lastmod', () => {
    const synthetic = [
      page('/numerology', 'en', '2026-11-20'),
      page('/numerology-calculator', 'en', '2027-02-31'),
      page('/name-numerology', 'en'),
      page('/numerologia', 'es', 'not-a-date'),
    ]
    const root = rootEntries(sitemapIndex('west', synthetic))
    expect(root.find((e) => e.file === 'en')?.lastmod).toBe('2026-11-20')
    expect(root.find((e) => e.file === 'es')?.lastmod).toBeUndefined()
    const child = sitemap(synthetic, origins.west, 'en', 'west')
    expect(dates(child)).toEqual(['2026-11-20'])
    expect(sitemapLastmods(synthetic, 'west').get('es')).toBeUndefined()
  })

  it('另一站点和不可收录页面的日期更新不影响本站子图日期', () => {
    const synthetic = [
      page('/numerology', 'en', '2026-11-20'),
      page('/hidden', 'en', '2026-12-30', { indexable: false }),
      page('/s/token', 'en', '2026-12-29'),
      page('/bazi-calculator', 'en', '2026-12-28', { site: 'east' }),
    ]
    expect(sitemapLastmods(synthetic, 'west').get('en')).toBe('2026-11-20')
  })
})
