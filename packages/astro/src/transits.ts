import {
  apparentLongitude,
  houseOf,
  normalizeDegrees,
  type PlanetKey,
  SIGN_KEYS,
  type SignKey,
  zodiacPosition,
} from './chart.ts'
import { planetStations, retrogradePeriods, retrogradeSigns } from './retrograde.ts'

/**
 * 某年的慢行星行运与水逆窗口（annual-report-2027 design 决策 7，tasks 7.1）：
 * - 木星至冥王星在该年内所在的星座段（进出星座的时刻），本命盘有宫头时再给每段经过的本命宫位；
 * - 该年的水星逆行期（复用 ./retrograde 的停滞搜索），有宫头时给开始与结束时落在的本命宫位。
 * 黄经与 ./chart 同一口径（地心视黄经）；年界按 UTC。确定性纯函数，只输出 key 与数值。
 */

export const TRANSIT_PLANETS = ['jupiter', 'saturn', 'uranus', 'neptune', 'pluto'] as const
export type TransitPlanet = (typeof TRANSIT_PLANETS)[number]

/** 行星在一个星座里的一段（与该年相交的部分） */
export type TransitSegment = {
  sign: SignKey
  /** 段的起止（UTC ms）；在年内进出星座时为进出时刻，否则为年界 */
  startMs: number
  endMs: number
  /** 在该年内进入这个星座（false 表示年初已在此座） */
  enteredInYear: boolean
  /** 在该年内离开这个星座 */
  leftInYear: boolean
  /** 进入时是逆行（倒退回上一个星座），只在 enteredInYear 时有意义 */
  enteredRetrograde: boolean
  /** 该段依次经过的本命宫位（1–12）；没有宫头时为 null */
  houses: number[] | null
}

export type PlanetTransit = { planet: TransitPlanet; segments: TransitSegment[] }

export type MercuryRetrograde = {
  startMs: number
  endMs: number
  /** 逆行期间经过的星座，从开始逆行时的星座起倒序 */
  signs: SignKey[]
  /** 开始与结束逆行时所在的本命宫位；没有宫头时为 null */
  houses: { start: number; end: number } | null
}

export type YearTransits = {
  year: number
  startMs: number
  endMs: number
  /** 是否按本命宫头给出了宫位 */
  housesKnown: boolean
  planets: PlanetTransit[]
  mercuryRetrogrades: MercuryRetrograde[]
}

/** 只用到本命盘的宫头；没有出生时间或地点时传 null，结果只含星座 */
export type TransitChart = { readonly houses: { readonly cusps: readonly number[] } } | null

const DAY_MS = 86_400_000
// 进出星座时刻二分到 1 秒（页面与提示词只用到日期）
const PRECISION_MS = 1_000
// 木星日行不超过约 0.25°，外行星更慢；按天步进时一步内不会跨两个星座或两次宫头（但可能同时跨一次宫头和一次星座边界）
const SCAN_STEP_MS = DAY_MS
// 水逆期最长约 24 天：搜索区间向年界外各留一个月，跨年的逆行期也能配对完整
const MERCURY_MARGIN_MS = 40 * DAY_MS

const signIndex = (longitude: number) => Math.floor(normalizeDegrees(longitude) / 30) % 12

/** 在 [lo, hi] 内二分到 1 秒，返回 classify 值改变后的一端（整毫秒，该时刻已是新值） */
function bisect(planet: PlanetKey, lo: number, hi: number, classify: (lon: number) => number) {
  const before = classify(apparentLongitude(planet, lo))
  let a = lo
  let b = hi
  while (b - a > PRECISION_MS) {
    const mid = (a + b) / 2
    if (classify(apparentLongitude(planet, mid)) === before) a = mid
    else b = mid
  }
  return Math.ceil(b)
}

function signedDelta(from: number, to: number): number {
  return ((to - from + 540) % 360) - 180
}

function planetSegments(
  planet: TransitPlanet,
  startMs: number,
  endMs: number,
  cusps: readonly number[] | null,
): TransitSegment[] {
  const house = (lon: number) => (cusps ? houseOf(lon, cusps) : 0)
  const segments: TransitSegment[] = []
  let lon = apparentLongitude(planet, startMs)
  let current: TransitSegment = {
    sign: SIGN_KEYS[signIndex(lon)] as SignKey,
    startMs,
    endMs,
    enteredInYear: false,
    leftInYear: false,
    enteredRetrograde: false,
    houses: cusps ? [house(lon)] : null,
  }
  for (let t0 = startMs; t0 < endMs; ) {
    const t1 = Math.min(t0 + SCAN_STEP_MS, endMs)
    const next = apparentLongitude(planet, t1)
    if (signIndex(next) !== signIndex(lon)) {
      const at = bisect(planet, t0, t1, signIndex)
      const entered = signIndex(apparentLongitude(planet, at))
      // 同一步内可能先过宫头、再换星座：旧段收尾前补上离开星座前一刻所在的宫位
      if (current.houses) {
        const h = house(apparentLongitude(planet, at - PRECISION_MS - 1))
        if (current.houses[current.houses.length - 1] !== h) current.houses.push(h)
      }
      current.endMs = at
      current.leftInYear = true
      segments.push(current)
      current = {
        sign: SIGN_KEYS[entered] as SignKey,
        startMs: at,
        endMs,
        enteredInYear: true,
        leftInYear: false,
        // 进入时黄经减小即为倒退回上一个星座
        enteredRetrograde: signedDelta(lon, next) < 0,
        houses: cusps ? [house(apparentLongitude(planet, at))] : null,
      }
    }
    if (current.houses) {
      const h = house(next)
      if (current.houses[current.houses.length - 1] !== h) current.houses.push(h)
    }
    lon = next
    t0 = t1
  }
  segments.push(current)
  return segments
}

function mercuryRetrogrades(
  startMs: number,
  endMs: number,
  cusps: readonly number[] | null,
): MercuryRetrograde[] {
  const stations = planetStations('mercury', startMs - MERCURY_MARGIN_MS, endMs + MERCURY_MARGIN_MS)
  return retrogradePeriods(stations)
    .filter((period) => period.endMs > startMs && period.startMs < endMs)
    .map((period) => ({
      startMs: period.startMs,
      endMs: period.endMs,
      signs: retrogradeSigns(period.startLongitude, period.endLongitude),
      houses: cusps
        ? { start: houseOf(period.startLongitude, cusps), end: houseOf(period.endLongitude, cusps) }
        : null,
    }))
}

/**
 * 某公历年（UTC 1 月 1 日 0 时至次年 1 月 1 日 0 时）的慢行星行运与水逆窗口。
 * `chart` 为本命盘（有出生时间与地点时）则按其宫头给出宫位，为 null 时只给星座。
 */
export function yearTransits(chart: TransitChart, year: number): YearTransits {
  if (!Number.isInteger(year) || year < 1801 || year > 2398)
    throw new RangeError('Transit year must be between 1801 and 2398')
  const cusps = chart?.houses.cusps ?? null
  if (cusps && cusps.length !== 12) throw new RangeError('Expected 12 house cusps')
  const startMs = Date.UTC(year, 0, 1)
  const endMs = Date.UTC(year + 1, 0, 1)
  return {
    year,
    startMs,
    endMs,
    housesKnown: cusps !== null,
    planets: TRANSIT_PLANETS.map((planet) => ({
      planet,
      segments: planetSegments(planet, startMs, endMs, cusps),
    })),
    mercuryRetrogrades: mercuryRetrogrades(startMs, endMs, cusps),
  }
}

/** 某时刻行星所在星座（测试与页面核对用，与 yearTransits 同一口径） */
export function transitSignAt(planet: PlanetKey, utcMs: number): SignKey {
  return zodiacPosition(apparentLongitude(planet, utcMs)).sign
}
