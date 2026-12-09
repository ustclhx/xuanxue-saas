import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { yearTransits } from '@xuanxue/astro/transits'
import { describe, expect, it } from 'vitest'
import { personalYearOf } from '../west-content/personal-year/calc.ts'
import {
  ANNUAL_WEST_MONTHS_SECTION_INDEX,
  annualMonthStructurePassed,
  westMonthPairs,
  westMonthStructure,
} from './annual-months.ts'
import { ANNUAL_REPORT_YEAR } from './annual-report.ts'
import {
  ANNUAL_WEST_SAMPLE_INPUT,
  annualWestSample,
  recomputeAnnualWest,
  retrogradeHouseRun,
} from './annual-west.ts'
import {
  annualWestYear,
  retrogradeDaysIn,
  westMonthHeading,
  westMonthOutlook,
} from './annual-west-data.ts'
import { readingDefinition } from './catalog.ts'
import { checkCompliance } from './compliance.ts'
import { deliveredReadingText, readingGuardYears } from './guard.ts'

// 西方站年度详批 annual-west 的复算与年运数据（annual-report-2027 design 决策 7、tasks 7.2）

const NOW = new Date('2026-12-09T08:00:00Z')
const BIRTH = { year: 1990, month: 5, day: 15 }
const LISBON = {
  hour: 10,
  minute: 30,
  latitude: 38.7223,
  longitude: -9.1393,
  timeZone: 'Europe/Lisbon',
}
const sky = yearTransits(null, ANNUAL_REPORT_YEAR)

type Result = ReturnType<typeof recomputeAnnualWest>['result']

describe('annualWestYear（免费区与复算共用）', () => {
  it('个人年与 personal year 计算器页同一引擎结果，数字根即页面显示的数', () => {
    for (const [month, day] of [
      [5, 15],
      [1, 1],
      [11, 29],
      [2, 29],
      [9, 9],
    ] as const) {
      const year = annualWestYear({ year: 2000, month, day }, sky)
      const page = personalYearOf({ month, day, year: ANNUAL_REPORT_YEAR })
      expect(year.personalYear.value).toBe(page?.engine.value)
      expect(year.personalYear.root).toBe(page?.value)
    }
  })

  it('样例生日：个人年 22（主数，根 4），十二个个人月与水逆天数', () => {
    const year = annualWestYear(BIRTH, sky)
    expect(year.lifePath).toEqual({ value: 3, master: false })
    expect(year.personalYear).toEqual({ value: 22, master: true, root: 4 })
    expect(year.months.map((m) => m.personalMonth.value)).toEqual([
      5, 6, 7, 8, 9, 1, 11, 3, 4, 5, 6, 7,
    ])
    expect(year.months.map((m) => m.mercuryRetrogradeDays)).toEqual([
      0, 20, 3, 0, 0, 21, 4, 0, 0, 22, 0, 0,
    ])
    expect(year.months.map((m) => m.outlook)).toEqual([
      'neutral',
      'careful',
      'careful',
      'smooth',
      'neutral',
      'careful',
      'neutral',
      'smooth',
      'neutral',
      'careful',
      'neutral',
      'neutral',
    ])
  })

  it('顺逆规则：水逆 ≥ 10 天或 7、9 月碰到水逆为谨慎；1、3、8 月无水逆为顺畅', () => {
    expect(westMonthOutlook(1, 0)).toBe('smooth')
    expect(westMonthOutlook(8, 1)).toBe('neutral')
    expect(westMonthOutlook(3, 10)).toBe('careful')
    expect(westMonthOutlook(7, 1)).toBe('careful')
    expect(westMonthOutlook(9, 0)).toBe('neutral')
    expect(westMonthOutlook(5, 9)).toBe('neutral')
  })

  it('水逆天数按 UTC 日历日计，开始与结束当天都算', () => {
    const window = [{ startMs: Date.UTC(2027, 1, 27, 18), endMs: Date.UTC(2027, 2, 2, 1) }]
    expect(retrogradeDaysIn(window, 2027, 2)).toBe(2)
    expect(retrogradeDaysIn(window, 2027, 3)).toBe(2)
    expect(retrogradeDaysIn(window, 2027, 4)).toBe(0)
  })

  it('逐月标题：月名后不接数字，不触发日期预言规则', () => {
    expect(westMonthHeading('en', 7, 11)).toBe('July · Personal Month 11')
    expect(westMonthHeading('es', 7, 11)).toBe('Julio · Mes personal 11')
    for (const locale of ['en', 'es'])
      for (let month = 1; month <= 12; month++) {
        const line = `${westMonthHeading(locale, month, 22)} will open new doors.`
        expect(checkCompliance(line, locale).violations).toEqual([])
      }
  })
})

describe('recomputeAnnualWest', () => {
  it('有出生时间与地点：给出本命宫位；输入规范化', () => {
    const r = recomputeAnnualWest({ ...BIRTH, ...LISBON }, NOW, 'en')
    expect(r.input).toEqual({ ...BIRTH, ...LISBON, houseSystem: 'placidus' })
    const result: Result = r.result
    expect(result.birthTimeAndPlaceKnown).toBe(true)
    expect(result.houseSystem).toBe('Placidus')
    const saturn = result.slowPlanets.find((p) => p.planet === 'Saturn')
    expect(saturn?.signs).toEqual([
      {
        sign: 'Aries',
        from: 'already there at the start of the year',
        to: 'still there at the end of the year',
        houses: ['10th house'],
      },
    ])
    expect(result.mercuryRetrogrades.map((m) => [m.from, m.to])).toEqual([
      ['early February', 'early March'],
      ['early June', 'early July'],
      ['early October', 'late October'],
    ])
    expect(result.months[3]).toMatchObject({
      heading: 'April · Personal Month 8',
      outlook: 'smooth-month candidate',
    })
  })

  it('只有生日、或只给时间 / 只给地点：没有宫位，输入只留生日（同一份有效资料一个哈希）', () => {
    for (const raw of [
      BIRTH,
      { ...BIRTH, hour: 10, minute: 30 },
      { ...BIRTH, latitude: 38.7, longitude: -9.1, timeZone: 'Europe/Lisbon' },
    ]) {
      const r = recomputeAnnualWest(raw, NOW, 'es')
      expect(r.input).toEqual(BIRTH)
      expect(r.result.birthTimeAndPlaceKnown).toBe(false)
      expect(r.result.houseSystem).toBeNull()
      expect(r.result.slowPlanets.every((p) => p.signs.every((s) => s.houses === null))).toBe(true)
      expect(r.result.mercuryRetrogrades.every((m) => m.houses === null)).toBe(true)
    }
    const es = recomputeAnnualWest(BIRTH, NOW, 'es').result
    expect(es.months[6]?.heading).toBe('Julio · Mes personal 11')
    expect(es.slowPlanets[0]?.signs.map((s) => [s.sign, s.to])).toEqual([
      ['Leo', 'finales de julio'],
      ['Virgo', 'sigue ahí al terminar el año'],
    ])
  })

  it('非法输入返回 400：不存在的日期、未来日期、时区未知、时间与地点不成对', () => {
    for (const raw of [
      { year: 1990, month: 2, day: 30 },
      { year: 2027, month: 1, day: 1 },
      { ...BIRTH, ...LISBON, timeZone: 'Mars/Olympus' },
      { ...BIRTH, hour: 10 },
      { ...BIRTH, latitude: 38.7 },
    ])
      expect(() => recomputeAnnualWest(raw, NOW, 'en'), JSON.stringify(raw)).toThrow(
        expect.objectContaining({ status: 400 }),
      )
  })

  it('注册后可用：版本记引擎与数据版本，结构检查按复算数据核对标题', () => {
    const definition = readingDefinition('annual-west', 'en')
    if (!definition) throw new Error('annual-west en missing')
    expect(readingDefinition('annual-west', 'es')?.prompt.version).toBe('annual-west.v1')
    expect(readingDefinition('annual-west', 'ja')).toBeUndefined()
    const recomputed = definition.recompute({ ...BIRTH, ...LISBON }, NOW)
    expect(recomputed.engineVersion).toBe('numerology@2+astro-chart@1+annual-west.1')
    const title = definition.prompt.sections[ANNUAL_WEST_MONTHS_SECTION_INDEX] as string
    expect(title).toBe('Month by Month and Mercury Retrograde')
    const months = (recomputed.result as Result).months
    const body = months
      .map((m) => `### ${m.heading}\n\nThree calm sentences about this month go here.`)
      .join('\n\n')
    const text = `## ${title}\n\nSmooth months: April\n\n${body}\n\n## Action Plan\n\n- Rest.`
    expect(annualMonthStructurePassed(westMonthStructure(text, title, recomputed.result))).toBe(
      true,
    )
    // Markdown 三级标题要求「### 」后有空格：「###January …」是普通文本，不算一个月的小节
    const glued = text.replace(`### ${months[0]?.heading}`, `###${months[0]?.heading}`)
    expect(annualMonthStructurePassed(westMonthStructure(glued, title, recomputed.result))).toBe(
      false,
    )
    const allGlued = text.replaceAll('### ', '###')
    expect(westMonthStructure(allGlued, title, recomputed.result).count).toBe(0)
    const shifted = text.replace(months[0]?.heading ?? '', 'January · Personal Month 6')
    expect(annualMonthStructurePassed(westMonthStructure(shifted, title, recomputed.result))).toBe(
      false,
    )
  })

  it('正文个人数配对：紧跟年份的个人年数按数据改正，独立写法只报不改', () => {
    const { result } = recomputeAnnualWest(BIRTH, NOW, 'en')
    const years = readingGuardYears('annual-west', 2026, BIRTH)
    const guard = (text: string, locale: string) =>
      deliveredReadingText(text, { locale, promptVersion: 'annual-west.v1', years }).text
    // 紧跟四位年份：指向明确，兜底改成数据里的 22
    expect(guard(`${ANNUAL_REPORT_YEAR} is a Personal Year 4.`, 'en')).toBe(
      `${ANNUAL_REPORT_YEAR} is a Personal Year 22.`,
    )
    // 独立写法：可能在讲周期的一般含义，不改写，但评测与日志按数据报出
    for (const [text, locale] of [
      ['This Personal Year 4 asks for structure.', 'en'],
      ['Este año personal 4 pide estructura.', 'es'],
    ] as const) {
      expect(guard(text, locale)).toBe(text)
      expect(westMonthPairs(text, locale, result)).toEqual([
        { kind: 'personal-year', text: text.match(/\S+ \S+ 4/)?.[0], found: 4, expected: 22 },
      ])
    }
    expect(westMonthPairs('Personal Year 22, often written 22/4.', 'en', result)).toEqual([])
    expect(westMonthPairs('Personal Year 22/4 rewards patience.', 'en', result)).toEqual([])
    // 月份配对：四月个人月是 8；标题行不查（由结构检查逐字核对）
    const april = result.months[3]
    expect(westMonthPairs(`${april?.month} (Personal Month 8) is open.`, 'en', result)).toEqual([])
    expect(westMonthPairs(`${april?.month} (Personal Month 5) is open.`, 'en', result)).toEqual([
      { kind: 'personal-month', text: `${april?.month} (Personal Month 5)`, found: 5, expected: 8 },
    ])
    expect(westMonthPairs(`### ${april?.month} (Personal Month 5)`, 'en', result)).toEqual([])
  })

  it('解锁卡示例段落按报告年数据生成，不写死年份与数据', () => {
    for (const locale of ['en', 'es'] as const) {
      const text = annualWestSample(locale)
      const { result } = recomputeAnnualWest(ANNUAL_WEST_SAMPLE_INPUT, NOW, locale)
      expect(text).toContain(String(result.reportYear))
      expect(text).toContain(` ${result.personalYear.value}`)
      for (const w of result.mercuryRetrogrades) {
        expect(text).toContain(w.from)
        expect(text).toContain(w.to)
      }
      // 年份只出现虚构生日 1990 与报告年
      expect(new Set(text.match(/\b\d{4}\b/g))).toEqual(
        new Set(['1990', String(ANNUAL_REPORT_YEAR)]),
      )
      expect(checkCompliance(text, locale).violations).toEqual([])
    }
    // 源码不写死报告年：样例段落与生成函数里没有四位数年份字面量（虚构生日 1990 除外）
    const source = readFileSync(join(__dirname, 'samples.ts'), 'utf8')
    const west = source.slice(source.indexOf("'annual-west': {"))
    expect(west.match(/\b20\d{2}\b/g)).toBeNull()
  })

  it('生成后兜底按报告年与生日核对个人年数', () => {
    expect(readingGuardYears('annual-west', 2026, BIRTH)).toEqual([
      { year: ANNUAL_REPORT_YEAR, personalYear: 22 },
    ])
  })
})

describe('数据档 annual-west.2（提示词 v2）', () => {
  it('水逆从开始宫倒数到结束宫，跨 12 → 1 时回绕', () => {
    expect(retrogradeHouseRun(8, 8)).toEqual([8])
    expect(retrogradeHouseRun(12, 11)).toEqual([12, 11])
    expect(retrogradeHouseRun(2, 12)).toEqual([2, 1, 12])
  })

  it('个人数带照抄写法，每月水逆行带所属窗口的完整起止；v1 数据不变', () => {
    const input = { ...BIRTH, ...LISBON }
    const v1 = recomputeAnnualWest(input, NOW, 'en')
    const v2 = recomputeAnnualWest(input, NOW, 'en', true)
    expect(v1.engineVersion).toBe('annual-west.1')
    expect(v2.engineVersion).toBe('annual-west.2')
    expect(v1.result.personalYear).not.toHaveProperty('name')
    expect(v2.result.personalYear).toMatchObject({ value: 22, root: 4, name: 'Personal Year 22' })
    const windows = v2.result.mercuryRetrogrades
    for (const [i, month] of v2.result.months.entries()) {
      const days = v1.result.months[i]?.mercuryRetrograde ?? ''
      if (days === 'none') expect(month.mercuryRetrograde).toBe('none')
      else expect(windows.some((w) => month.mercuryRetrograde.includes(`${w.window}`))).toBe(true)
    }
    const es = recomputeAnnualWest(input, NOW, 'es', true).result
    expect(es.personalYear).toMatchObject({ name: 'año personal 22' })
  })
})
