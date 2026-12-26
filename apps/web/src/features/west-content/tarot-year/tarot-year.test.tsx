import { readFileSync } from 'node:fs'
import { CARD_MEANINGS } from '@xuanxue/tarot'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { templateConfig } from '../../../server/template-config.ts'
import { prerenderEntryPages } from '../../marketing/prerender.ts'
import { directoryGroups } from '../../tools/directory.ts'
import { toolsForSite } from '../../tools/registry.ts'
import { WEST_CONTENT_ROUTES } from '../routes.ts'
import {
  neighborCard,
  stepText,
  wrongFields,
  type YearCardSum,
  yearCardId,
  yearCardOf,
} from './calc.ts'
import { tarotYearPage } from './page.functions.ts'
import { TarotYearPage } from './page.tsx'
import { TAROT_YEAR_LOCALES, TAROT_YEAR_PATHS, TAROT_YEAR_TOOL_ROUTES } from './paths.ts'

vi.mock('content-collections', () => import('../../../../.content-collections/generated/index.js'))
vi.mock('../../marketing/marketing-shell.tsx', () => ({
  MarketingShell: ({ children }: { children: unknown }) => children,
}))

type Entry = Parameters<typeof tarotYearPage>[1] & { readonly locale: string }
const entries: Entry[] = JSON.parse(
  readFileSync(
    new URL('../../../../.content-collections/generated/allTarotYears.js', import.meta.url),
    'utf8',
  )
    .replace(/^\s*export default\s*/, '')
    .trim()
    .replace(/;$/, ''),
)
const pageOf = (locale: 'en' | 'es', today = '2026-12-26') => {
  const entry = entries.find((item) => item.locale === locale)
  if (!entry) throw new Error(`missing ${locale}`)
  return tarotYearPage(locale, entry, { breadcrumb: [], titleOf: (path) => path }, today)
}

const steps = (sum: YearCardSum | undefined) => sum?.steps.map(stepText)
/** 某年的全部生日（含 2 月 29 日） */
function* birthdays() {
  for (let month = 1; month <= 12; month++) for (let day = 1; day <= 31; day++) yield { month, day }
}
const resultsOf = (year: number) =>
  [...birthdays()].flatMap((date) => yearCardOf({ ...date, year }) ?? [])

describe('两种算法', () => {
  it('7 月 15 日、2027：通行算法 15，Destiny Matrix 6', () => {
    const result = yearCardOf({ month: 7, day: 15, year: 2027 })
    expect(result?.tarot.card).toBe(15)
    expect(steps(result?.tarot)).toEqual(['7 + 15 + 2027 = 2049', '2 + 0 + 4 + 9 = 15'])
    expect(result?.matrix.card).toBe(6)
    expect(steps(result?.matrix)).toEqual(['2 + 0 + 2 + 7 = 11', '7 + 15 + 11 = 33', '3 + 3 = 6'])
  })

  it('公开来源里的例子：4 月 15 日、2026 → 11；3 月 14 日矩阵算法 2026 → 9、2027 → 10', () => {
    expect(yearCardOf({ month: 4, day: 15, year: 2026 })?.tarot.card).toBe(11)
    expect(yearCardOf({ month: 3, day: 14, year: 2026 })?.matrix.card).toBe(9)
    expect(yearCardOf({ month: 3, day: 14, year: 2027 })?.matrix.card).toBe(10)
  })

  it('矩阵算法先把大于 22 的日与年份各位之和化小', () => {
    expect(steps(yearCardOf({ month: 7, day: 24, year: 2027 }, true)?.matrix)).toEqual([
      '2 + 4 = 6',
      '2 + 0 + 2 + 7 = 11',
      '6 + 7 + 11 = 24',
      '2 + 4 = 6',
    ])
    expect(steps(yearCardOf({ month: 1, day: 1, year: 1999 })?.matrix)?.slice(0, 2)).toEqual([
      '1 + 9 + 9 + 9 = 28',
      '2 + 8 = 10',
    ])
  })

  it('恰好 22 不再化小，对应 The Fool（major-00）', () => {
    expect(yearCardOf({ month: 11, day: 11, year: 1953 })?.tarot.card).toBe(1 + 9 + 7 + 5)
    const matrix = yearCardOf({ month: 2, day: 9, year: 2027 })?.matrix
    expect(matrix?.card).toBe(22)
    expect(yearCardId(22)).toBe('major-00')
    expect(yearCardId(8)).toBe('major-08')
    expect(CARD_MEANINGS.en[yearCardId(8)]?.name).toBe('Strength')
    expect(CARD_MEANINGS.en[yearCardId(11)]?.name).toBe('Justice')
  })

  it('闰日有效，不存在的日期与范围外的年份无效', () => {
    expect(yearCardOf({ month: 2, day: 29, year: 2027 })?.tarot.card).toBe(2 + 0 + 5 + 8)
    for (const [month, day, year] of [
      [2, 30, 2027],
      [4, 31, 2027],
      [13, 1, 2027],
      [0, 1, 2027],
      [1, 0, 2027],
      [Number.NaN, 1, 2027],
      [1, 1, 1899],
      [1, 1, 2101],
    ] as const)
      expect(yearCardOf({ month, day, year }), `${month}/${day}/${year}`).toBeNull()
    expect(yearCardOf({ month: 1, day: 1, year: 1900 })).not.toBeNull()
    expect(yearCardOf({ month: 12, day: 31, year: 2100 })).not.toBeNull()
  })

  it('1900–2100 每年 366 个生日，两种算法都在 1–22，每步算式成立', () => {
    let bad = 0
    for (let year = 1900; year <= 2100; year++) {
      const all = resultsOf(year)
      if (all.length !== 366) bad++
      for (const { tarot, matrix } of all)
        for (const { card, steps } of [tarot, matrix]) {
          if (!(Number.isInteger(card) && card >= 1 && card <= 22)) bad++
          if (steps.at(-1)?.result !== card) bad++
        }
    }
    expect(bad).toBe(0)
  })

  it('正文写到的数量：2026、2027 通行算法只落在 5–17；2027 年 6 号分别有 15 与 38 个生日', () => {
    for (const year of [2026, 2027]) {
      const cards = resultsOf(year).map((result) => result.tarot.card)
      expect([Math.min(...cards), Math.max(...cards)]).toEqual([5, 17])
    }
    const all = resultsOf(2027)
    expect(all.filter((result) => result.tarot.card === 6)).toHaveLength(15)
    expect(all.filter((result) => result.matrix.card === 6)).toHaveLength(38)
    for (const [month, day] of [
      [1, 3],
      [5, 8],
      [12, 1],
    ] as const)
      expect(yearCardOf({ month, day, year: 2027 })?.tarot.card).toBe(6)
  })

  it('报错只标出错的那一项：缺月只标月，2 月 31 日只标日', () => {
    const none = Number.NaN
    expect(wrongFields({ month: 0, day: 15 })).toEqual({ month: true, day: false })
    expect(wrongFields({ month: 0, day: 31 })).toEqual({ month: true, day: false })
    expect(wrongFields({ month: 2, day: 31 })).toEqual({ month: false, day: true })
    expect(wrongFields({ month: 2, day: 29 })).toEqual({ month: false, day: false })
    expect(wrongFields({ month: 7, day: none })).toEqual({ month: false, day: true })
    expect(wrongFields({ month: 0, day: none })).toEqual({ month: true, day: true })
  })

  it('上一张、下一张首尾相接', () => {
    expect([neighborCard(1, -1), neighborCard(22, 1), neighborCard(6, 1)]).toEqual([22, 1, 7])
  })
})

describe('地址与注册', () => {
  it('只有 en、es 两个地址，都构建期预渲染', () => {
    expect(WEST_CONTENT_ROUTES.filter((route) => route.collection === 'tarot-year')).toHaveLength(2)
    expect(
      prerenderEntryPages(templateConfig, TAROT_YEAR_TOOL_ROUTES).map((page) => page.path),
    ).toEqual(
      expect.arrayContaining(['/tarot-year-card-calculator', '/es/calculadora-arcano-del-ano']),
    )
  })

  it.each(TAROT_YEAR_LOCALES)('%s：进「全部工具」塔罗分组，不进页头下拉', (locale) => {
    const tarot = directoryGroups('west', locale).find((group) => group.group === 'tarot')
    expect(tarot?.tools.map((tool) => tool.path)).toContain(TAROT_YEAR_PATHS[locale])
    expect(toolsForSite('west', locale).map((tool) => tool.path)).not.toContain(
      TAROT_YEAR_PATHS[locale],
    )
  })
})

describe.each(TAROT_YEAR_LOCALES)('%s 页面', (locale) => {
  const { seo, payload } = pageOf(locale)
  const html = renderToStaticMarkup(<TarotYearPage payload={payload} />)

  it('标题连站名 ≤60、描述 ≤160，年份随构建期变化，两种语言互为对应页', () => {
    expect(`${seo.title} | Arcanumber`.length).toBeLessThanOrEqual(60)
    expect(seo.description.length).toBeLessThanOrEqual(160)
    expect(seo.title).toContain('2027')
    expect(pageOf(locale, '2027-12-01').seo.title).toContain('2028')
    expect(seo.alternates).toEqual(TAROT_YEAR_PATHS)
    expect(html.match(/<h1/g)).toHaveLength(1)
    expect(html).not.toContain('{year}')
  })

  it('22 段解读全在服务端网页里，初次只显示 6 号，结果区为空', () => {
    for (const card of payload.cards) expect(html).toContain(`data-year-card="${card.n}"`)
    const shown = [...html.matchAll(/<article data-year-card="(\d+)"(?! hidden)/g)]
    expect(shown.map((match) => match[1])).toEqual(['6'])
    expect(html).not.toContain('data-yearly-lead="tarot-year-card"')
    expect(html).toContain('data-yearly-lead="tarot-year-lovers"')
    expect(new Set(payload.cards.map((card) => card.name)).size).toBe(22)
  })

  it('正文里的加法算式都成立', () => {
    const text = JSON.stringify(payload.sections)
    const sums = [...text.matchAll(/(\d+(?:\s*\+\s*\d+)+)\s*=\s*(\d+)/g)]
    expect(sums.length).toBeGreaterThan(4)
    for (const [all, left = '', right] of sums)
      expect(
        left.split('+').reduce((sum, value) => sum + Number(value), 0),
        all,
      ).toBe(Number(right))
  })

  it('正文链到本语言的 6 号个人年与 The Lovers 牌义页', () => {
    const prefix = locale === 'es' ? '/es' : ''
    const [personal, lovers] =
      locale === 'es'
        ? ['/ano-personal/6', '/tarot/cartas/the-lovers']
        : ['/personal-year-number/6', '/tarot/cards/the-lovers']
    expect(html).toContain(`href="${prefix}${personal}"`)
    expect(html).toContain(`href="${prefix}${lovers}"`)
  })
})
