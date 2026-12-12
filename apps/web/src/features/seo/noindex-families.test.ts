import { afterEach, describe, expect, it, vi } from 'vitest'
import { llmsTxt, sitemap } from './crawlers.ts'
import { NOINDEX_FOLLOW, pageHead, pageSite, type SeoPage } from './metadata.ts'
import { indexableBodyLinks, isNoindexPage, NOINDEX_FAMILIES } from './noindex-families.ts'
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

const key = (page: SeoPage) => `${pageSite(page)}:${page.locale}:${page.path}`
type FamilyKey = keyof typeof NOINDEX_FAMILIES
const FAMILY_SIZE: Readonly<Record<FamilyKey, number>> = {
  eastZodiacPair: 234,
  eastTarotFeelings: 78,
  eastDayMaster: 4,
}
const HUBS = ['/生肖配对', '/띠궁합', '/chinese-zodiac-compatibility', '/tarot-feelings']
const DAY_MASTER_CANONICALS = {
  ko: 'https://ganjiday.com/ko/%EC%9D%BC%EA%B0%84',
  'zh-Hant': 'https://ganjiday.com/zh-hant/%E6%97%A5%E4%B8%BB%E6%9F%A5%E8%A9%A2',
  ja: 'https://ganjiday.com/ja/%E6%97%A5%E5%B9%B2',
  en: 'https://ganjiday.com/day-master-calculator',
} as const

/** 测试中切换族的开关（撤回只改配置里的 enabled，其余逻辑在调用时读取它） */
function setEnabled(key: FamilyKey, enabled: boolean) {
  ;(NOINDEX_FAMILIES[key] as { enabled: boolean }).enabled = enabled
}
const configured = Object.fromEntries(
  Object.entries(NOINDEX_FAMILIES).map(([name, family]) => [name, family.enabled]),
) as Record<FamilyKey, boolean>
afterEach(() => {
  for (const [name, enabled] of Object.entries(configured)) setEnabled(name as FamilyKey, enabled)
})

/** 每个族在「当前配置」「全部开启」「全部关闭」下都校验，撤回（改为 false）时测试照样通过 */
describe.each([
  ['当前配置', null],
  ['全部开启', true],
  ['全部关闭', false],
] as const)('按页面族 noindex（%s）', (_label, override) => {
  function pagesNow() {
    if (override !== null)
      for (const name of Object.keys(NOINDEX_FAMILIES)) setEnabled(name as FamilyKey, override)
    return getPublicPages()
  }

  it('清单里不可索引的页面恰好是开启的族匹配到的页面，数量对得上，别的族一个都不受影响', () => {
    const pages = pagesNow()
    // 新增 indexable: false 的页面必须先登记到 NOINDEX_FAMILIES，否则这里失败
    const noindexed = pages
      .filter((page) => page.indexable === false)
      .map(key)
      .sort()
    const matched = pages
      .filter((page) => isNoindexPage(pageSite(page), page.locale, page.path))
      .map(key)
      .sort()
    expect(noindexed).toEqual(matched)
    expect(noindexed.every((item) => item.startsWith('east:'))).toBe(true)
    const expected = (Object.keys(FAMILY_SIZE) as FamilyKey[])
      .filter((name) => NOINDEX_FAMILIES[name].enabled)
      .reduce((sum, name) => sum + FAMILY_SIZE[name], 0)
    expect(noindexed).toHaveLength(expected)
    for (const hub of HUBS)
      expect(pages.find((page) => page.path === hub)?.indexable, hub).not.toBe(false)
  })

  it('每个族、每种语言的枢纽下都有子页（路径规则没有过时）；开启的子页 head 为 noindex，关闭的可索引且在站点地图', () => {
    const pages = pagesNow()
    for (const [name, family] of Object.entries(NOINDEX_FAMILIES)) {
      for (const [locale, hub] of Object.entries(family.hubs)) {
        const child = pages.find(
          (page) =>
            pageSite(page) === family.site &&
            page.locale === locale &&
            page.path.startsWith(`${hub}/`),
        )
        if (!child) throw new Error(`${name} ${locale}: 枢纽 ${hub} 下没有子页`)
        const head = pageHead(child, '')
        const robots = head.meta.some((meta) => 'name' in meta && meta.name === 'robots')
        const xml = sitemap(pages, '', locale, family.site)
        const loc = head.links.find((link) => link.rel === 'canonical')?.href ?? ''
        expect(
          head.links.filter((link) => link.rel === 'canonical'),
          name,
        ).toHaveLength(1)
        if (family.enabled) {
          expect(head.meta, name).toContainEqual({ name: 'robots', content: NOINDEX_FOLLOW })
          expect(
            head.links.some((link) => 'hrefLang' in link),
            name,
          ).toBe(false)
          expect(xml, name).not.toContain(`<loc>${loc}</loc>`)
          expect(llmsTxt(family.site) ?? '', name).not.toContain(`(${loc})`)
        } else {
          // 撤回后：恢复可索引、回到站点地图
          expect(robots, name).toBe(false)
          expect(xml, name).toContain(`<loc>${loc}</loc>`)
        }
      }
    }
  })

  it('按页登记的单页都在清单里；关闭开关后进站点地图与 llms.txt、各语言互指 hreflang，x-default 为英文页', () => {
    const pages = pagesNow()
    const family = NOINDEX_FAMILIES.eastDayMaster
    const entries = Object.entries(family.pages)
    const found = entries.map(([locale, path]) => {
      const page = pages.find(
        (item) => pageSite(item) === family.site && item.locale === locale && item.path === path,
      )
      if (!page) throw new Error(`清单里没有 ${locale} ${path}`)
      return page
    })
    const llms = llmsTxt(family.site) ?? ''
    const expectedHreflang = { ...DAY_MASTER_CANONICALS, 'x-default': DAY_MASTER_CANONICALS.en }
    for (const page of found) {
      const expectedUrl = DAY_MASTER_CANONICALS[page.locale as keyof typeof DAY_MASTER_CANONICALS]
      const head = pageHead(page, '')
      const canonical = head.links.find((link) => link.rel === 'canonical')?.href ?? ''
      expect(canonical, page.path).toBe(expectedUrl)
      const hasRobots = head.meta.some((meta) => 'name' in meta && meta.name === 'robots')
      if (family.enabled)
        expect(head.meta, page.path).toContainEqual({ name: 'robots', content: NOINDEX_FOLLOW })
      else expect(hasRobots, page.path).toBe(false)
      const hreflang = Object.fromEntries(
        head.links.flatMap((link) => ('hrefLang' in link ? [[link.hrefLang, link.href]] : [])),
      )
      const listed = sitemap(pages, '', page.locale, family.site).includes(
        `<loc>${expectedUrl}</loc>`,
      )
      expect(listed, page.path).toBe(!family.enabled)
      expect(llms.includes(`(${expectedUrl})`), `llms.txt ${page.path}`).toBe(!family.enabled)
      expect(hreflang, page.path).toEqual(family.enabled ? {} : expectedHreflang)
    }
  })

  it('可索引页正文里指向 noindex 子页的链接改指枢纽页，族关闭时原样保留', () => {
    pagesNow()
    const html = `<a href="${encodeURI('/zh-hans/生肖配对/属鼠和属牛')}">子丑</a><a href="/zh-hans/生肖/属牛">牛</a>`
    const rewritten = indexableBodyLinks(html, 'east', 'zh-Hans')
    if (NOINDEX_FAMILIES.eastZodiacPair.enabled)
      expect(rewritten).toBe(
        `<a href="${encodeURI('/zh-hans/生肖配对')}">子丑</a><a href="/zh-hans/生肖/属牛">牛</a>`,
      )
    else expect(rewritten).toBe(html)
  })
})
