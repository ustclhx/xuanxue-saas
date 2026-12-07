import { describe, expect, it, vi } from 'vitest'
import { sitemap, sitemapIndex, sitemapLocales } from './crawlers.ts'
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

// 根站点地图索引的每个子图都要带 lastmod（子图内最新的正文更新日期），否则搜索引擎不知道子图已更新
describe('根站点地图索引的 lastmod', () => {
  const pages = getPublicPages()

  it.each(['east', 'west'] as const)('%s 站每个子图条目都有合法的 YYYY-MM-DD', (site) => {
    const entries = sitemapIndex(site, pages).match(/<sitemap>.*?<\/sitemap>/g) ?? []
    expect(entries).toHaveLength(sitemapLocales(site).length)
    for (const entry of entries) {
      const date = entry.match(/<lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod>/)?.[1]
      expect(date, `${entry} 缺少 YYYY-MM-DD 格式的 lastmod`).toBeDefined()
      expect(Number.isNaN(Date.parse(`${date}T00:00:00Z`)), `${entry} 的日期不合法`).toBe(false)
    }
  })

  it('取子图里最新的日期', () => {
    const locale = 'ko'
    const childDates = [
      ...sitemap(pages, 'https://ganjiday.com', locale, 'east').matchAll(
        /<lastmod>(\d{4}-\d{2}-\d{2})/g,
      ),
    ].map((m) => m[1] as string)
    const newest = childDates.sort().at(-1)
    expect(sitemapIndex('east', pages)).toContain(
      `/sitemap/ko.xml</loc><lastmod>${newest}</lastmod>`,
    )
  })
})
