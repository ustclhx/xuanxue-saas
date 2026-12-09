// 该年慢行星行运与水逆窗口（annual-report-2027 tasks 7.1）：
// 1. 与同一引擎（./chart 的视黄经、星座与宫位）逐日交叉核对：每段内每天的星座、宫位都与 chartPositions / houseOf 一致，
//    进出星座的时刻前后一分钟分属两个星座；
// 2. 水逆窗口与 Swiss Ephemeris 的停滞时刻（fixtures/swisseph-retrograde-stations.json，retrograde.test.ts 同一夹具）
//    逐项相差不超过 8 分钟（水星的分级门槛）；
// 3. 进出星座的日期与公开星历常见日期（UTC 日期，±1 天）一致。
import { chartPositions, houseOf, natalChart, SIGN_KEYS } from '@xuanxue/astro/chart'
import { localToUtc } from '@xuanxue/astro/places'
import { TRANSIT_PLANETS, transitSignAt, yearTransits } from '@xuanxue/astro/transits'
import { describe, expect, it } from 'vitest'
import reference from './fixtures/swisseph-retrograde-stations.json'

const DAY = 86_400_000
const MINUTE = 60_000
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

// 首页西方站样例：1990-05-15 10:30 里斯本（Europe/Lisbon），Placidus
const LISBON = { latitude: 38.7223, longitude: -9.1393 }
const lisbon = natalChart({
  utcMs: localToUtc({ year: 1990, month: 5, day: 15, hour: 10, minute: 30 }, 'Europe/Lisbon').utcMs,
  ...LISBON,
})
const wholeSign = natalChart({
  utcMs: lisbon.utcMs,
  ...LISBON,
  houseSystem: 'whole-sign',
})

describe('yearTransits', () => {
  const years = [2025, 2026, 2027, 2028]

  // 每年逐日、逐行星核对，CI 机器负载高时单个用例要 5–7 秒，默认 5 秒上限会误判超时
  it.each(years)(
    '%i: segments tile the year and agree with chartPositions every day',
    { timeout: 30_000 },
    (year) => {
      const result = yearTransits(lisbon, year)
      expect(result.housesKnown).toBe(true)
      expect(result.planets.map((p) => p.planet)).toEqual([...TRANSIT_PLANETS])
      for (const { planet, segments } of result.planets) {
        expect(segments[0]?.startMs).toBe(result.startMs)
        expect(segments.at(-1)?.endMs).toBe(result.endMs)
        segments.forEach((segment, i) => {
          if (i > 0) {
            const previous = segments[i - 1]
            expect(segment.startMs).toBe(previous?.endMs)
            expect(segment.enteredInYear).toBe(true)
            expect(previous?.leftInYear).toBe(true)
            // 进出时刻前后一分钟分属两个星座
            expect(transitSignAt(planet, segment.startMs - MINUTE)).toBe(previous?.sign)
            expect(transitSignAt(planet, segment.startMs)).toBe(segment.sign)
            expect(segment.sign).not.toBe(previous?.sign)
          }
          const seen: number[] = []
          for (let t = segment.startMs; t < segment.endMs; t += DAY) {
            const position = chartPositions(t)[planet]
            expect(position.sign).toBe(segment.sign)
            const house = houseOf(position.longitude, lisbon.houses.cusps)
            if (seen.at(-1) !== house) seen.push(house)
          }
          // 逐日抽样得到的宫位序列是逐分钟结果的子序列（同序）
          const houses = segment.houses ?? []
          let k = 0
          for (const h of houses) if (h === seen[k]) k++
          expect(k).toBe(seen.length)
        })
      }
    },
  )

  it('marks a retrograde re-entry into the previous sign', () => {
    const saturn = yearTransits(null, 2025).planets.find((p) => p.planet === 'saturn')
    expect(saturn?.segments.map((s) => [s.sign, s.enteredRetrograde])).toEqual([
      ['pisces', false],
      ['aries', false],
      ['pisces', true],
    ])
  })

  it('matches commonly published ingress dates (UTC, ±1 day)', () => {
    const ingresses = (year: number) =>
      yearTransits(null, year).planets.flatMap(({ planet, segments }) =>
        segments
          .filter((s) => s.enteredInYear)
          .map((s) => ({ planet, sign: s.sign, at: s.startMs })),
      )
    const all = [...ingresses(2025), ...ingresses(2026), ...ingresses(2027)].sort(
      (a, b) => a.at - b.at,
    )
    const published: [string, string, string][] = [
      ['neptune', 'aries', '2025-03-30'],
      ['saturn', 'aries', '2025-05-25'],
      ['jupiter', 'cancer', '2025-06-09'],
      ['uranus', 'gemini', '2025-07-07'],
      ['saturn', 'pisces', '2025-09-01'],
      ['neptune', 'pisces', '2025-10-22'],
      ['uranus', 'taurus', '2025-11-08'],
      ['neptune', 'aries', '2026-01-26'],
      ['saturn', 'aries', '2026-02-14'],
      ['uranus', 'gemini', '2026-04-26'],
      ['jupiter', 'leo', '2026-06-30'],
      ['jupiter', 'virgo', '2027-07-26'],
    ]
    expect(all.map(({ planet, sign }) => `${planet}:${sign}`)).toEqual(
      published.map(([planet, sign]) => `${planet}:${sign}`),
    )
    all.forEach(({ at }, i) => {
      const expected = Date.parse(`${published[i]?.[2]}T12:00:00Z`)
      expect(Math.abs(at - expected)).toBeLessThanOrEqual(1.5 * DAY)
    })
  })

  it('2027: Saturn, Uranus, Neptune and Pluto stay in one sign; Jupiter moves from Leo to Virgo', () => {
    const result = yearTransits(null, 2027)
    expect(
      Object.fromEntries(result.planets.map((p) => [p.planet, p.segments.map((s) => s.sign)])),
    ).toEqual({
      jupiter: ['leo', 'virgo'],
      saturn: ['aries'],
      uranus: ['gemini'],
      neptune: ['aries'],
      pluto: ['aquarius'],
    })
    expect(result.housesKnown).toBe(false)
    expect(result.planets.every((p) => p.segments.every((s) => s.houses === null))).toBe(true)
    expect(result.mercuryRetrogrades.every((m) => m.houses === null)).toBe(true)
  })

  it.each(years)(
    '%i: Mercury retrograde windows match Swiss Ephemeris stations (≤ 8 min)',
    (year) => {
      const start = Date.UTC(year, 0, 1)
      const end = Date.UTC(year + 1, 0, 1)
      const stations = reference.stations.filter((s) => s.planet === 'mercury')
      const periods = stations.flatMap((s, i) => {
        const next = stations[i + 1]
        return s.kind === 'retrograde' && next?.kind === 'direct'
          ? [{ startMs: Date.parse(s.utc), endMs: Date.parse(next.utc) }]
          : []
      })
      const expected = periods.filter((p) => p.endMs > start && p.startMs < end)
      const ours = yearTransits(null, year).mercuryRetrogrades
      // 夹具只到 2029-01-01；2028 年末跨年的逆行期在夹具中缺少结束停滞
      expect(ours.length).toBeGreaterThanOrEqual(expected.length)
      expected.forEach((p, i) => {
        expect(Math.abs((ours[i]?.startMs ?? 0) - p.startMs)).toBeLessThanOrEqual(8 * MINUTE)
        expect(Math.abs((ours[i]?.endMs ?? 0) - p.endMs)).toBeLessThanOrEqual(8 * MINUTE)
      })
    },
  )

  it('2027 Mercury retrograde windows by UTC date', () => {
    expect(
      yearTransits(null, 2027).mercuryRetrogrades.map((m) => [
        day(m.startMs),
        day(m.endMs),
        m.signs,
      ]),
    ).toEqual([
      ['2027-02-09', '2027-03-03', ['pisces', 'aquarius']],
      ['2027-06-10', '2027-07-04', ['cancer', 'gemini']],
      ['2027-10-07', '2027-10-28', ['scorpio', 'libra']],
    ])
  })

  it('同一天先过宫头、再换星座：旧星座段也列出离开前进入的宫位', () => {
    // 1990-05-15 09:01 UTC 里斯本：2027 年木星离开狮子座的同一天先从第 2 宫进第 3 宫，再进处女座
    const chart = natalChart({ utcMs: Date.UTC(1990, 4, 15, 9, 1), ...LISBON })
    const jupiter = yearTransits(chart, 2027).planets.find((p) => p.planet === 'jupiter')
    const leo = jupiter?.segments.find((s) => s.sign === 'leo' && s.leftInYear)
    expect(leo).toBeDefined()
    if (!leo) return
    const before = chartPositions(leo.endMs - 2_000).jupiter.longitude
    expect(houseOf(before, chart.houses.cusps)).toBe(3)
    expect(leo.houses).toEqual([2, 3])
    // 每段的宫位列表都以段首宫位开头、以离开前一刻的宫位结尾
    for (const { planet, segments } of yearTransits(chart, 2027).planets)
      for (const segment of segments) {
        const at = (ms: number) =>
          houseOf(
            chartPositions(ms)[planet as keyof ReturnType<typeof chartPositions>].longitude,
            chart.houses.cusps,
          )
        expect(segment.houses?.[0], planet).toBe(at(segment.startMs))
        expect(segment.houses?.at(-1), planet).toBe(at(segment.endMs - 2_000))
      }
  })

  it('gives natal houses for Mercury retrograde start and end', () => {
    for (const m of yearTransits(lisbon, 2027).mercuryRetrogrades) {
      expect(m.houses).not.toBeNull()
      const startLon = chartPositions(m.startMs).mercury.longitude
      const endLon = chartPositions(m.endMs).mercury.longitude
      expect(m.houses?.start).toBe(houseOf(startLon, lisbon.houses.cusps))
      expect(m.houses?.end).toBe(houseOf(endLon, lisbon.houses.cusps))
    }
  })

  it('whole-sign houses: each sign segment sits in exactly one house', () => {
    const ascendant = SIGN_KEYS.indexOf(wholeSign.ascendant.sign)
    for (const { segments } of yearTransits(wholeSign, 2027).planets)
      for (const segment of segments) {
        const house = ((SIGN_KEYS.indexOf(segment.sign) - ascendant + 12) % 12) + 1
        expect(segment.houses).toEqual([house])
      }
  })

  it('is deterministic and rejects years outside the ephemeris range', () => {
    expect(yearTransits(lisbon, 2027)).toEqual(yearTransits(lisbon, 2027))
    expect(() => yearTransits(null, 1800)).toThrow(RangeError)
    expect(() => yearTransits(null, 2027.5)).toThrow(RangeError)
    expect(() => yearTransits({ houses: { cusps: [0, 30] } }, 2027)).toThrow(RangeError)
  })
})
