import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { compatSeoPages } from '../src/features/east-content/compat/seo-pages.ts'
import { yearlySeoPages } from '../src/features/east-content/yearly/seo-pages.ts'
import { zodiacPairSeoPages } from '../src/features/east-content/zodiac-pair/seo-pages.ts'
import type { SeoPage } from '../src/features/seo/metadata.ts'
import { clampShareCardTitle } from '../src/features/share-cards/layout.tsx'
import { numerologySeoPages } from '../src/features/tools/numerology/routes.ts'
import {
  type PersonalYearEntry,
  personalYearPage,
} from '../src/features/west-content/personal-year/page.functions.ts'
import {
  PERSONAL_YEAR_LOCALES,
  PERSONAL_YEAR_PATHS,
} from '../src/features/west-content/personal-year/paths.ts'
import { resolveBuildDate } from './build-date.ts'
import { ogImagePages, pageOgTitle } from './og-images.ts'

vi.mock('content-collections', () => import('../.content-collections/generated/index.js'))

function generated<T>(name: string): T[] {
  return JSON.parse(
    readFileSync(new URL(`../.content-collections/generated/${name}.js`, import.meta.url), 'utf8')
      .replace(/^\s*export default\s*/, '')
      .trim()
      .replace(/;$/, ''),
  )
}

const links = () => ({ breadcrumb: [], titleOf: (path: string) => path })
const samePage = (a: Pick<SeoPage, 'path' | 'locale' | 'site'>) => (b: SeoPage) =>
  b.path === a.path && b.locale === a.locale && (a.site === undefined || b.site === a.site)

describe('构建日期：页面与分享图同一来源', () => {
  it('vite.config.ts 用 resolveBuildDate 取日期，并把同一个值交给 ogImages', () => {
    const config = readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8')
    expect(config).toContain('const buildDate = resolveBuildDate()')
    expect(config).toContain('__BUILD_DATE__: JSON.stringify(buildDate)')
    expect(config).toContain('ogImages({ buildDate })')
  })

  it('BUILD_DATE 11-30 构建得当年、12-01 得下一年：个人年数网页标题与分享图标题年份相同', () => {
    const entries = generated<PersonalYearEntry>('allPersonalYears')
    for (const [date, year, other] of [
      ['2026-11-30', '2026', '2027'],
      ['2026-12-01', '2027', '2026'],
    ] as const) {
      const buildDate = resolveBuildDate({ BUILD_DATE: date })
      expect(buildDate).toBe(date)
      const og = ogImagePages(buildDate)
      for (const locale of PERSONAL_YEAR_LOCALES) {
        const web = personalYearPage(locale, 'index', entries, links, buildDate)?.seo.title ?? ''
        const page = og.find(samePage({ path: PERSONAL_YEAR_PATHS[locale], locale }))
        expect(page).toBeDefined()
        const image = pageOgTitle(page as SeoPage)
        for (const text of [web, image]) {
          expect(text).toContain(year)
          expect(text).not.toContain(other)
        }
      }
    }
  })

  it('BUILD_DATE 格式不对时构建报错', () => {
    expect(() => resolveBuildDate({ BUILD_DATE: '2026/12/01' })).toThrow(/YYYY-MM-DD/)
    expect(resolveBuildDate({}, new Date('2026-12-08T00:00:00Z'))).toBe('2026-12-08')
  })
})

describe('分享图实际选出的标题完整显示', () => {
  const buildDate = '2026-12-08'
  const og = ogImagePages(buildDate)
  const personalYears = generated<PersonalYearEntry>('allPersonalYears')
  const zodiacPairs = generated<Parameters<typeof zodiacPairSeoPages>[0][number]>('allZodiacPairs')
  // 每组页面的标题取内容集合：构建漏接整组时，分享图会退回注册表的主词，标题对不上即失败
  const groups: Record<string, readonly SeoPage[]> = {
    年度生肖四种语言: yearlySeoPages(generated('allYearlies')),
    合盘整组: compatSeoPages(generated('allCompats')),
    英语生肖配对总表: zodiacPairSeoPages(zodiacPairs).filter(
      (page) => page.locale === 'en' && page.parent === '/',
    ),
    数字命理工具页: numerologySeoPages([]) as SeoPage[],
    // 注册表页面在清单里不带 site（按语言归属西方站），这里只按地址与语言对照
    个人年数计算器: PERSONAL_YEAR_LOCALES.flatMap((locale) => {
      const page = personalYearPage(locale, 'index', personalYears, links, buildDate)
      if (!page) return []
      const { site: _site, ...seo } = page.seo
      return [seo]
    }),
  }

  for (const [name, expected] of Object.entries(groups)) {
    it(`${name}：分享图取该页标题，短标题不被截断`, () => {
      expect(expected.length).toBeGreaterThan(0)
      for (const page of expected) {
        const actual = og.find(samePage(page))
        expect(actual, `${page.locale} ${page.path} 不在分享图清单`).toBeDefined()
        expect(actual?.title).toBe(page.title)
        const title = pageOgTitle(actual as SeoPage)
        expect(clampShareCardTitle(title, true), `${page.locale} ${page.path}`).toBe(title)
      }
    })
  }
})
