import { describe, expect, it, vi } from 'vitest'
import { NOINDEX_FOLLOW, pageHead, pageSite, type SeoPage } from './metadata.ts'
import { isNoindexPage, NOINDEX_FAMILIES } from './noindex-families.ts'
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

describe('按页面族 noindex（seo/noindex-families.ts）', () => {
  const pages = getPublicPages()

  it('清单里不可索引的页面恰好是登记族匹配到的页面，别的族一个都不受影响', () => {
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
  })

  it('每个启用的族、每种语言都至少匹配到一页（路径规则没有过时）', () => {
    for (const [name, family] of Object.entries(NOINDEX_FAMILIES)) {
      if (!family.enabled) continue
      for (const locale of Object.keys(family.paths))
        expect(
          pages.some(
            (page) =>
              pageSite(page) === family.site &&
              page.locale === locale &&
              isNoindexPage(family.site, locale, page.path),
          ),
          `${name} ${locale}`,
        ).toBe(true)
    }
  })

  it('当前两族共 312 页（生肖配对 3×78、塔罗感情 78），枢纽页仍可索引', () => {
    const count = pages.filter((page) => page.indexable === false).length
    const expected =
      (NOINDEX_FAMILIES.eastZodiacPair.enabled ? 234 : 0) +
      (NOINDEX_FAMILIES.eastTarotFeelings.enabled ? 78 : 0)
    expect(count).toBe(expected)
    for (const hub of ['/生肖配对', '/띠궁합', '/chinese-zodiac-compatibility', '/tarot-feelings'])
      expect(pages.find((page) => page.path === hub)?.indexable).not.toBe(false)
  })

  it('noindex 页的 head 输出 noindex, follow、canonical 自指、没有 hreflang；可索引页不输出 robots', () => {
    const hidden = pages.find((page) => page.indexable === false)
    const shown = pages.find((page) => page.path === '/生肖配对')
    if (!hidden || !shown) throw new Error('fixture pages missing')
    const head = pageHead(hidden, '')
    expect(head.meta).toContainEqual({ name: 'robots', content: NOINDEX_FOLLOW })
    expect(head.links.filter((link) => link.rel === 'canonical')).toHaveLength(1)
    expect(head.links.some((link) => 'hrefLang' in link)).toBe(false)
    expect(pageHead(shown, '').meta.some((meta) => 'name' in meta && meta.name === 'robots')).toBe(
      false,
    )
  })
})
