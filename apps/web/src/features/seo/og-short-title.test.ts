import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { compatSeoPages } from '../east-content/compat/seo-pages.ts'
import { zodiacPairSeoPages } from '../east-content/zodiac-pair/seo-pages.ts'
import { clampShareCardTitle } from '../share-cards/layout.tsx'
import { withContentYear } from '../tools/build-date.ts'
import {
  NUMEROLOGY_LOCALES,
  NUMEROLOGY_TOOLS,
  type NumerologyToolId,
  numerologyTool,
} from '../tools/numerology/routes.ts'
import { ogImageTitle } from './og-title.ts'

function generated<T>(name: string): T[] {
  return JSON.parse(
    readFileSync(
      new URL(`../../../.content-collections/generated/${name}.js`, import.meta.url),
      'utf8',
    )
      .replace(/^\s*export default\s*/, '')
      .trim()
      .replace(/;$/, ''),
  )
}

type Entry = { title: string; og_title?: string }

/**
 * 分享图短标题（SeoPage.ogTitle）是专为放进分享图写的：必须完整放下，不被截成省略号；
 * 也不能与 Title 冒号前的部分相同（相同就不必另写）。
 */
describe('分享图短标题', () => {
  const shortTitles = [
    ...['allCompats', 'allZodiacPairs', 'allPersonalYears'].flatMap((name) =>
      generated<Entry>(name).flatMap((entry) =>
        entry.og_title
          ? [{ og: withContentYear(entry.og_title), title: withContentYear(entry.title) }]
          : [],
      ),
    ),
    ...NUMEROLOGY_LOCALES.flatMap((locale) =>
      (Object.keys(NUMEROLOGY_TOOLS) as NumerologyToolId[]).flatMap((id) => {
        const tool = numerologyTool(id, locale)
        return tool.og ? [{ og: tool.og, title: tool.title }] : []
      }),
    ),
  ]

  it('内容集合里写的短标题都传到了页面清单（分享图读取的 ogTitle）', () => {
    for (const [name, toPages] of [
      ['allCompats', compatSeoPages],
      ['allZodiacPairs', zodiacPairSeoPages],
    ] as const) {
      const entries = generated<Entry & Parameters<typeof toPages>[0][number]>(name)
      const pages = (toPages as (items: typeof entries) => { title: string; ogTitle?: string }[])(
        entries,
      )
      for (const entry of entries.filter((item) => item.og_title))
        expect(pages.find((page) => page.title === entry.title)?.ogTitle).toBe(entry.og_title)
    }
  })

  it('有登记的短标题', () => {
    expect(shortTitles.length).toBeGreaterThan(0)
  })

  it('完整放进分享图，且不同于 Title 冒号前的部分', () => {
    for (const { og, title } of shortTitles) {
      expect(clampShareCardTitle(og, true)).toBe(og)
      expect(og).not.toBe(ogImageTitle(title))
    }
  })
})
