import { Solar } from 'lunar-javascript'
import { describe, expect, it } from 'vitest'
import {
  type BirthInput,
  computeChart,
  monthlyOutlook,
  monthOutlookOf,
  yearMonths,
  yearStartsAt,
} from '../src/index.ts'

const STEM_HANZI = '甲乙丙丁戊己庚辛壬癸'
const BRANCH_HANZI = '子丑寅卯辰巳午未申酉戌亥'
const STEMS = ['jia', 'yi', 'bing', 'ding', 'wu', 'ji', 'geng', 'xin', 'ren', 'gui']
const BRANCHES = ['zi', 'chou', 'yin', 'mao', 'chen', 'si', 'wu', 'wei', 'shen', 'you', 'xu', 'hai']
const hanzi = (m: { stem: string; branch: string }) =>
  `${STEM_HANZI[STEMS.indexOf(m.stem)]}${BRANCH_HANZI[BRANCHES.indexOf(m.branch)]}`

const sample: BirthInput = {
  calendar: 'solar',
  year: 1990,
  month: 5,
  day: 15,
  time: { hour: 10, minute: 30 },
  gender: 'male',
  location: { city: 'taipei' },
}

describe('yearStartsAt', () => {
  it('给出该年立春的时刻：2027 年在北京时间 2 月 4 日，与流月第一个月的起点相同', () => {
    const beijing = new Date(Date.parse(yearStartsAt(2027)) + 8 * 3600_000)
    expect([beijing.getUTCFullYear(), beijing.getUTCMonth() + 1, beijing.getUTCDate()]).toEqual([
      2027, 2, 4,
    ])
  })
})

describe('yearMonths', () => {
  it('2027 年月序为壬寅到癸丑，公历 2 月到次年 1 月', () => {
    const months = yearMonths(2027)
    expect(months.map(hanzi)).toEqual([
      '壬寅',
      '癸卯',
      '甲辰',
      '乙巳',
      '丙午',
      '丁未',
      '戊申',
      '己酉',
      '庚戌',
      '辛亥',
      '壬子',
      '癸丑',
    ])
    expect(months.map((m) => m.gregorianMonth)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 1])
  })

  it('抽样年份的月干支与 lunar-javascript 一致（交节后一天取月柱）', () => {
    for (const year of [1950, 1984, 2000, 2026, 2027, 2033, 2049]) {
      const outlook = monthlyOutlook(computeChart(sample, { referenceYear: year }), year)
      for (const m of outlook.months) {
        const d = new Date(Date.parse(m.startsAt) + 8 * 3600_000 + 86_400_000)
        const gz: string = Solar.fromYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate())
          .getLunar()
          .getMonthInGanZhiExact()
        expect(hanzi(m)).toBe(gz)
      }
      expect(
        outlook.months.map(({ stem, branch, gregorianMonth }) => ({
          stem,
          branch,
          gregorianMonth,
        })),
      ).toEqual(yearMonths(year))
    }
  })
})

describe('年份范围', () => {
  it('yearMonths 与 monthlyOutlook 只接受 1900–2100 的整数年', () => {
    const chart = computeChart(sample, { referenceYear: 2027 })
    for (const year of [99, 1899, 2101, 2027.5, Number.NaN]) {
      expect(() => yearMonths(year)).toThrow(RangeError)
      expect(() => monthlyOutlook(chart, year)).toThrow(RangeError)
    }
    expect(yearMonths(1900)).toHaveLength(12)
    expect(yearMonths(2100)).toHaveLength(12)
  })
})

describe('monthlyOutlook', () => {
  it('节的时刻与 lunar-javascript 节气表一致，同一输入结果相同', () => {
    const chart = computeChart(sample, { referenceYear: 2027 })
    const outlook = monthlyOutlook(chart, 2027)
    expect(outlook).toEqual(monthlyOutlook(chart, 2027))
    expect(outlook.approximate).toBe(false)
    // 从交节前三天起找下一个「节」（lunar-javascript 只认节、不含中气），比对时刻
    for (const m of outlook.months) {
      const before = new Date(Date.parse(m.startsAt) + 8 * 3600_000 - 3 * 86_400_000)
      const s = Solar.fromYmd(
        before.getUTCFullYear(),
        before.getUTCMonth() + 1,
        before.getUTCDate(),
      )
        .getLunar()
        .getNextJie()
        .getSolar()
      const expected =
        Date.UTC(
          s.getYear(),
          s.getMonth() - 1,
          s.getDay(),
          s.getHour(),
          s.getMinute(),
          s.getSecond(),
        ) -
        8 * 3600_000
      expect(Math.abs(Date.parse(m.startsAt) - expected)).toBeLessThanOrEqual(60_000)
    }
    expect(outlook.months[0]?.startsAt.startsWith('2027-02-04')).toBe(true)
  })

  it('日支为丑：丁未月标记与日柱六冲及与流年同支', () => {
    const input: BirthInput = { ...sample, year: 1990, month: 5, day: 24 }
    const chart = computeChart(input, { referenceYear: 2027 })
    expect(chart.pillars.day.branch).toBe('chou')
    const wei = monthlyOutlook(chart, 2027).months[5]
    expect(wei && hanzi(wei)).toBe('丁未')
    expect(wei?.relations).toContainEqual({ with: 'day', type: 'clash' })
    expect(wei?.relations).toContainEqual({ with: 'annual', type: 'sameBranch' })
  })

  it('顺逆标记：冲刑日柱或流年、干支皆忌为 careful；干支皆喜且无冲刑为 smooth', () => {
    const fav = { stem: 'favorable', branch: 'favorable' } as const
    const unfav = { stem: 'unfavorable', branch: 'unfavorable' } as const
    const mixed = { stem: 'favorable', branch: 'unfavorable' } as const
    expect(monthOutlookOf({ relations: [], favorable: fav })).toBe('smooth')
    expect(monthOutlookOf({ relations: [], favorable: unfav })).toBe('careful')
    expect(monthOutlookOf({ relations: [], favorable: mixed })).toBe('neutral')
    expect(monthOutlookOf({ relations: [{ with: 'day', type: 'punish' }], favorable: fav })).toBe(
      'careful',
    )
    expect(
      monthOutlookOf({ relations: [{ with: 'annual', type: 'clash' }], favorable: mixed }),
    ).toBe('careful')
    // 与其他柱、大运的冲刑不影响标记
    expect(
      monthOutlookOf({
        relations: [
          { with: 'month', type: 'clash' },
          { with: 'decade', type: 'punish' },
        ],
        favorable: fav,
      }),
    ).toBe('smooth')
    // 首页样例命盘：庚金身强，申、酉月干支皆忌；戌月冲日支辰
    const months = monthlyOutlook(computeChart(sample, { referenceYear: 2027 }), 2027).months
    const tags = Object.fromEntries(months.map((m) => [hanzi(m), m.outlook]))
    expect(tags.戊申).toBe('careful')
    expect(tags.己酉).toBe('careful')
    expect(tags.庚戌).toBe('careful')
  })

  it('无时辰：照常给出 12 个月，关系不含时柱并标记 approximate', () => {
    const chart = computeChart({ ...sample, time: null }, { referenceYear: 2027 })
    const outlook = monthlyOutlook(chart, 2027)
    expect(outlook.approximate).toBe(true)
    expect(outlook.months).toHaveLength(12)
    expect(outlook.months.flatMap((m) => m.relations).some((r) => r.with === 'hour')).toBe(false)
  })
})
