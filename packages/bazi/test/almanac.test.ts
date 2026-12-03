import { Lunar, LunarUtil, Solar } from 'lunar-javascript'
import { Direction, Duty, Ecliptic, Sound, TwelveStar, Zodiac } from 'tyme4ts'
import { describe, expect, it } from 'vitest'
import {
  ALMANAC_RULES_VERSION,
  almanacDay,
  almanacMonth,
  lunarNewYearAt,
  nayinTable,
  terrainTable,
  zodiacBoundaries,
  zodiacYears,
} from '../src/almanac.ts'
import { BRANCHES, type Branch, STEMS, type Stem } from '../src/constants.ts'
import { DUTY_KEYS } from '../src/daily.ts'
import { BaziInputError } from '../src/input.ts'

const STEM_HANZI = '甲乙丙丁戊己庚辛壬癸'
const BRANCH_HANZI = '子丑寅卯辰巳午未申酉戌亥'
const ganZhi = ({ stem, branch }: { stem: Stem; branch: Branch }) =>
  `${STEM_HANZI[STEMS.indexOf(stem)]}${BRANCH_HANZI[BRANCHES.indexOf(branch)]}`

describe('黄历', () => {
  // 全年 365 天逐日跑完整黄历（每天约 0.3 ms：三伏、梅雨、农历节日各要向前推算）再与 lunar-javascript 对照，
  // 本机约 0.4 s；CI 上 turbo 并行跑全部包、各自开 vitest 工作线程，4 核 runner 争用下实测 3.0–5.6 s，
  // 超过默认 5 s。与 tojeong 的样本对照一样给出明确上限，不删减天数。
  it('2026 全年逐日的建除、十二神与冲煞与 lunar-javascript 一致', { timeout: 30_000 }, () => {
    for (let month = 1; month <= 12; month++) {
      const { days } = almanacMonth(2026, month)
      const expectedCount = new Date(Date.UTC(2026, month, 0)).getUTCDate()
      expect(days.map(({ date }) => date.day)).toEqual(
        Array.from({ length: expectedCount }, (_, i) => i + 1),
      )
      for (const row of days) {
        const date = `2026-${month}-${row.date.day}`
        const lunar = Solar.fromYmd(2026, month, row.date.day).getLunar()
        expect(Duty.fromIndex(DUTY_KEYS.indexOf(row.duty)).getName(), date).toBe(lunar.getZhiXing())
        expect(TwelveStar.fromIndex(row.twelveStarIndex).getName(), date).toBe(
          lunar.getDayTianShen(),
        )
        expect(Ecliptic.fromIndex(row.eclipticIndex).getName(), date).toBe(
          lunar.getDayTianShenType(),
        )
        expect(Zodiac.fromIndex(row.clashZodiacIndex).getName(), date).toBe(
          lunar.getDayChongShengXiao(),
        )
        expect(Direction.fromIndex(row.ominousDirectionIndex).getName(), date).toBe(
          lunar.getDaySha(),
        )
      }
    }
  })

  it('固定 2026-11-22 为庚子日、白虎（黑道）、冲马煞南', () => {
    const day = almanacDay({ year: 2026, month: 11, day: 22 })
    expect(day).toMatchObject({
      rulesVersion: ALMANAC_RULES_VERSION,
      stem: 'geng',
      branch: 'zi',
      twelveStarIndex: 6,
      eclipticIndex: 1,
      clashZodiacIndex: 6,
      ominousDirectionIndex: 8,
    })
    // 年、月柱：丙午年（2026 立春后）、己亥月（立冬后）
    expect(ganZhi(nayinTable()[day.yearCycleIndex] as { stem: Stem; branch: Branch })).toBe('丙午')
    expect(ganZhi(nayinTable()[day.monthCycleIndex] as { stem: Stem; branch: Branch })).toBe('己亥')
    // 2027-02-04 当天 09:46 交立春：按日计年柱已为丁未，月柱壬寅
    const lichun = almanacDay({ year: 2027, month: 2, day: 4 })
    expect(ganZhi(nayinTable()[lichun.yearCycleIndex] as { stem: Stem; branch: Branch })).toBe(
      '丁未',
    )
    expect(ganZhi(nayinTable()[lichun.monthCycleIndex] as { stem: Stem; branch: Branch })).toBe(
      '壬寅',
    )
  })

  it.each([
    [5, 0, 2, 'outside', 5, '占门炉 外西北'],
    [9, 4, 0, 'outside', 0, '房床碓 外正北'],
    [14, 4, 5, 'inside', 0, '占房床 房内北'],
    [19, 4, 4, 'inside', 4, '房床栖 房内中'],
    [21, 1, 0, 'inside', 8, '占碓磨 房内南'],
    [30, 0, 3, 'outside', 7, '占大门 外东北'],
  ])(
    '2027-01-%i 的胎神占位、内外及方位与 lunar-javascript 一致',
    (day, heavenStemIndex, earthBranchIndex, side, directionIndex, position) => {
      expect(almanacDay({ year: 2027, month: 1, day }).fetus).toEqual({
        heavenStemIndex,
        earthBranchIndex,
        side,
        directionIndex,
      })
      expect(Solar.fromYmd(2027, 1, day).getLunar().getDayPositionTai()).toBe(position)
    },
  )

  it('月表列出交节时刻、月建变化与农历月界，并保留交节日的重复建除', () => {
    const june = almanacMonth(2026, 6)
    expect(june.days).toHaveLength(30)
    expect(june.solarTerms).toEqual([
      { index: 11, time: { year: 2026, month: 6, day: 5, hour: 23, minute: 48, second: 21 } },
      { index: 12, time: { year: 2026, month: 6, day: 21, hour: 16, minute: 24, second: 30 } },
    ])
    expect(june.monthBranchChanges).toEqual([
      { date: { year: 2026, month: 6, day: 5 }, from: 'si', to: 'wu' },
    ])
    expect(june.lunarMonthStarts).toEqual([
      {
        date: { year: 2026, month: 6, day: 15 },
        lunar: { year: 2026, month: 5, day: 1, isLeapMonth: false },
      },
    ])
    expect(june.days.slice(3, 5).map(({ duty }) => duty)).toEqual(['ding', 'ding'])
    expect(june.days[4]?.solarTerm).toEqual({ index: 11, beginsToday: true })
  })

  it('节令与春节按引擎序号输出', () => {
    expect(almanacDay({ year: 2026, month: 6, day: 11 }).plumRain).toEqual({
      phaseIndex: 0,
      dayIndex: 0,
    })
    expect(almanacDay({ year: 2026, month: 7, day: 8 }).plumRain).toEqual({
      phaseIndex: 1,
      dayIndex: 0,
    })
    expect(almanacDay({ year: 2026, month: 7, day: 20 }).dogDays).toEqual({
      phaseIndex: 0,
      dayIndex: 5,
    })
    expect(almanacDay({ year: 2026, month: 12, day: 25 }).nineDays).toEqual({
      phaseIndex: 0,
      dayIndex: 3,
    })
    expect(almanacDay({ year: 2026, month: 2, day: 17 }).festivals).toContainEqual({
      calendar: 'lunar',
      index: 0,
    })
  })

  it('清明与上巳同日时两个节日都返回，清明节只在交节日出现', () => {
    // 1900–2100 年共 9 年清明与农历三月初三同日：1916、1954、1973、2011、2030、2049、2068、2079、2098
    for (const date of [
      { year: 2011, month: 4, day: 5 },
      { year: 2049, month: 4, day: 4 },
    ]) {
      expect(almanacDay(date).festivals).toEqual([
        { calendar: 'lunar', index: 3 },
        { calendar: 'lunar', index: 4 },
      ])
    }
    expect(almanacDay({ year: 2026, month: 4, day: 5 }).festivals).toEqual([
      { calendar: 'lunar', index: 4 },
    ])
    expect(almanacDay({ year: 2026, month: 12, day: 22 }).festivals).toContainEqual({
      calendar: 'lunar',
      index: 10,
    })
  })

  it('精算时刻与历书日跨日时，逐日的交节标记和月表时刻一致', () => {
    const september = almanacMonth(1927, 9)
    expect(september.solarTerms[0]).toMatchObject({ index: 17, time: { day: 9 } })
    expect(september.days[7]?.solarTerm).toEqual({ index: 16, beginsToday: false })
    expect(september.days[8]?.solarTerm).toEqual({ index: 17, beginsToday: true })
  })

  it('月表保留闰月初一，非法年月沿用日期错误', () => {
    expect(almanacMonth(2023, 3).lunarMonthStarts).toContainEqual({
      date: { year: 2023, month: 3, day: 22 },
      lunar: { year: 2023, month: 2, day: 1, isLeapMonth: true },
    })
    expect(() => almanacMonth(2026, 13)).toThrow(BaziInputError)
  })
})

describe('生肖与八字表格', () => {
  // 120 年逐年对照：本机约 0.2 s，CI 争用下实测约 0.9 s，同样给出明确上限
  it('1924–2043 的各年立春、春节、年干支和纳音与 lunar-javascript 一致', {
    timeout: 30_000,
  }, () => {
    const boundaries = zodiacBoundaries()
    const years = BRANCHES.flatMap((branch) => {
      const rows = zodiacYears(branch)
      expect(rows).toHaveLength(10)
      expect(rows.every((row) => row.branch === branch)).toBe(true)
      return rows
    }).sort((a, b) => a.year - b.year)
    expect(boundaries.map(({ year }) => year)).toEqual(
      Array.from({ length: 120 }, (_, i) => 1924 + i),
    )
    expect(years.map(({ year }) => year)).toEqual(boundaries.map(({ year }) => year))
    for (const [i, row] of years.entries()) {
      const { year, branch, lichun, lunarNewYear } = row
      const lunar = Solar.fromYmd(year, 2, 20).getLunar()
      const spring = lunar.getJieQiTable().立春
      const newYear = Lunar.fromYmd(year, 1, 1).getSolar()
      expect(lichun, String(year)).toEqual({
        year: spring.getYear(),
        month: spring.getMonth(),
        day: spring.getDay(),
        hour: spring.getHour(),
        minute: spring.getMinute(),
        second: spring.getSecond(),
      })
      expect(lunarNewYear, String(year)).toEqual({
        year: newYear.getYear(),
        month: newYear.getMonth(),
        day: newYear.getDay(),
      })
      expect(boundaries[i]).toEqual({
        year,
        branch,
        lichunEpochMs: Date.UTC(
          year,
          spring.getMonth() - 1,
          spring.getDay(),
          spring.getHour() - 8,
          spring.getMinute(),
          spring.getSecond(),
        ),
        lunarNewYear,
      })
      expect(ganZhi(row), String(year)).toBe(lunar.getYearInGanZhi())
      expect(Sound.fromIndex(row.nayinIndex).getName(), String(year)).toBe(lunar.getYearNaYin())
    }
  })

  it('立春时刻可用固定偏移换算，春节仍是原公历日', () => {
    const year2025 = (utcOffsetMinutes: number) =>
      zodiacYears('si', { utcOffsetMinutes }).find(({ year }) => year === 2025)
    expect(year2025(480)).toMatchObject({
      lichun: { year: 2025, month: 2, day: 3, hour: 22, minute: 10, second: 28 },
      lunarNewYear: { year: 2025, month: 1, day: 29 },
    })
    expect(year2025(540)).toMatchObject({
      lichun: { year: 2025, month: 2, day: 3, hour: 23, minute: 10, second: 28 },
      lunarNewYear: { year: 2025, month: 1, day: 29 },
    })
    expect(year2025(600)?.lichun).toMatchObject({ day: 4, hour: 0, minute: 10 })
  })

  it('正月初一可按时区换算：默认与春节一致，UTC+9 在合朔晚于北京时间 23 点的年份晚一天', () => {
    const shifted: string[] = []
    for (const { year, lunarNewYear } of zodiacBoundaries()) {
      expect(lunarNewYearAt(year), String(year)).toEqual(lunarNewYear)
      const korea = lunarNewYearAt(year, { utcOffsetMinutes: 540 })
      if (korea.day !== lunarNewYear.day) {
        // 只可能顺延一天
        const next = new Date(Date.UTC(year, lunarNewYear.month - 1, lunarNewYear.day + 1))
        expect(korea).toEqual({
          year,
          month: next.getUTCMonth() + 1,
          day: next.getUTCDate(),
        })
        shifted.push(`${year}-${korea.month}-${korea.day}`)
      }
    }
    // 韩国설날与中国春节不同日的年份（1997 年、2027 年等为常被引用的例子）
    expect(shifted).toEqual([
      '1944-1-26',
      '1954-2-4',
      '1958-2-19',
      '1966-1-22',
      '1988-2-18',
      '1997-2-8',
      '2027-2-7',
      '2028-1-27',
    ])
  })

  it('六十甲子逐项匹配 lunar-javascript 纳音', () => {
    const rows = nayinTable()
    expect(rows).toHaveLength(60)
    expect(new Set(rows.map(ganZhi)).size).toBe(60)
    for (const [i, row] of rows.entries()) {
      expect(row.cycleIndex).toBe(i)
      expect(Sound.fromIndex(row.nayinIndex).getName(), ganZhi(row)).toBe(
        LunarUtil.NAYIN[ganZhi(row)],
      )
    }
  })

  it('十二长生按十干、十二支索引，阳干顺排与阴干逆排', () => {
    const rows = terrainTable()
    expect(rows.map(({ stem }) => stem)).toEqual(STEMS)
    for (const { terrainByBranch } of rows) {
      expect(Object.keys(terrainByBranch)).toEqual(BRANCHES)
      expect(new Set(Object.values(terrainByBranch)).size).toBe(12)
    }
    expect(rows[0]?.terrainByBranch).toMatchObject({ hai: 0, zi: 1 })
    expect(rows[1]?.terrainByBranch).toMatchObject({ wu: 0, si: 1 })
  })
})
