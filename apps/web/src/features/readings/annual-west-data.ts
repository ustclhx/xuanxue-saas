import type { PlanetKey, SignKey } from '@xuanxue/astro/chart'
import type { YearTransits } from '@xuanxue/astro/transits'
import { lifePath, personalMonth, personalYear } from '@xuanxue/numerology'
import { EN_MONTH_NAMES } from './annual-report.ts'

/**
 * 西方站年度详批 `annual-west` 的年度数据（annual-report-2027 design 决策 7）：个人年、12 个个人月、
 * 每月的水逆天数与顺逆标记。只含纯函数、不导入 catalog 与提示词：
 * 年运页（/yearly-forecast、/es/pronostico-anual）的免费区在浏览器直接调用 `annualWestYear`，
 * 服务端复算（annual-west.ts）用同一函数，两边结果一致。
 */

export const ANNUAL_WEST_KIND = 'annual-west'

/** 西方站年运报告的语言 */
export const ANNUAL_WEST_LOCALES = ['en', 'es'] as const
export type AnnualWestLocale = (typeof ANNUAL_WEST_LOCALES)[number]

export type MonthOutlook = 'smooth' | 'careful' | 'neutral'

export interface WestNumber {
  /** 引擎结果，保留主数（个人年保留 11、22、33；个人月保留 11、22，与 `@xuanxue/numerology` 一致） */
  readonly value: number
  readonly master: boolean
  /** 数字根 1–9（主数读作 11 → 2、22 → 4、33 → 6，与 personal year 计算器页一致） */
  readonly root: number
}

export interface WestMonth {
  /** 公历月 1–12 */
  readonly month: number
  readonly personalMonth: WestNumber
  /** 该月（UTC 日历日）与水星逆行期重叠的天数 */
  readonly mercuryRetrogradeDays: number
  readonly outlook: MonthOutlook
}

export interface AnnualWestYear {
  readonly year: number
  readonly lifePath: Omit<WestNumber, 'root'>
  readonly personalYear: WestNumber
  readonly months: readonly WestMonth[]
}

const DAY_MS = 86_400_000

const digitRoot = (value: number) => (value === 0 ? 0 : 1 + ((value - 1) % 9))
const number = (n: { value: number; master: boolean }): WestNumber => ({
  value: n.value,
  master: n.master,
  root: digitRoot(n.value),
})

/** 个人月数字根为 1、3、8（开始、表达、成果）且该月没有水逆：顺畅月候选 */
export const SMOOTH_ROOTS: ReadonlySet<number> = new Set([1, 3, 8])
/** 个人月数字根为 7、9（沉淀、收尾）且该月有水逆：谨慎月候选 */
export const CAREFUL_ROOTS: ReadonlySet<number> = new Set([7, 9])
/** 水逆覆盖该月至少这么多天：不论个人月数，都是谨慎月候选 */
export const CAREFUL_RETROGRADE_DAYS = 10

/**
 * 每月顺逆标记（design 决策 7，由服务端算好，模型只从中挑选）：
 * - careful：该月有 ≥ 10 天处在水逆期，或个人月数字根为 7、9 且该月有水逆；
 * - smooth：个人月数字根为 1、3、8，且该月没有水逆；
 * - neutral：其余月份。
 */
export function westMonthOutlook(root: number, mercuryRetrogradeDays: number): MonthOutlook {
  if (
    mercuryRetrogradeDays >= CAREFUL_RETROGRADE_DAYS ||
    (CAREFUL_ROOTS.has(root) && mercuryRetrogradeDays > 0)
  )
    return 'careful'
  if (SMOOTH_ROOTS.has(root) && mercuryRetrogradeDays === 0) return 'smooth'
  return 'neutral'
}

/** 某年某月（UTC 日历日）与水逆期重叠的天数 */
export function retrogradeDaysIn(
  windows: readonly { readonly startMs: number; readonly endMs: number }[],
  year: number,
  month: number,
): number {
  const first = Date.UTC(year, month - 1, 1)
  const days = Math.round((Date.UTC(year, month, 1) - first) / DAY_MS)
  let count = 0
  for (let d = 0; d < days; d++) {
    const start = first + d * DAY_MS
    if (windows.some((w) => w.startMs < start + DAY_MS && w.endMs > start)) count++
  }
  return count
}

/**
 * 年运数据：生日（出生年只影响生命灵数）+ 该年行运（只用到水逆窗口，`yearTransits(null, year)` 即可）。
 * 个人年与个人月沿用 `@xuanxue/numerology` 的 `personalYear`、`personalMonth`（与 personal year 页、每日数字同一规则）。
 */
export function annualWestYear(
  birth: { readonly year: number; readonly month: number; readonly day: number },
  transits: Pick<YearTransits, 'year' | 'mercuryRetrogrades'>,
): AnnualWestYear {
  const year = transits.year
  const path = lifePath(birth)
  return {
    year,
    lifePath: { value: path.value, master: path.master },
    personalYear: number(personalYear(birth, year)),
    months: Array.from({ length: 12 }, (_, i) => {
      const month = i + 1
      const personal = number(personalMonth(birth, { year, month }))
      const mercuryRetrogradeDays = retrogradeDaysIn(transits.mercuryRetrogrades, year, month)
      return {
        month,
        personalMonth: personal,
        mercuryRetrogradeDays,
        outlook: westMonthOutlook(personal.root, mercuryRetrogradeDays),
      }
    }),
  }
}

export const ES_MONTH_NAMES = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
] as const

/** 公历月名（首字母大写）：en 英文，es 西语 */
export function westMonthName(locale: string, month: number): string {
  const names = locale === 'es' ? ES_MONTH_NAMES : EN_MONTH_NAMES
  const name = names[month - 1]
  if (!name) throw new RangeError(`Unknown month ${month}`)
  return name
}

/**
 * 逐月小节标题（不含 `### `），模型照抄数据里的这一行，结算前的结构检查按同一函数核对。
 * 月名后不接数字（compliance.ts 把「月名 + 数字 + 断言语气」视为日期预言），用「·」隔开。
 */
export function westMonthHeading(locale: string, month: number, personal: number): string {
  return locale === 'es'
    ? `${westMonthName(locale, month)} · Mes personal ${personal}`
    : `${westMonthName(locale, month)} · Personal Month ${personal}`
}

const ES_SIGNS: Record<SignKey, string> = {
  aries: 'Aries',
  taurus: 'Tauro',
  gemini: 'Géminis',
  cancer: 'Cáncer',
  leo: 'Leo',
  virgo: 'Virgo',
  libra: 'Libra',
  scorpio: 'Escorpio',
  sagittarius: 'Sagitario',
  capricorn: 'Capricornio',
  aquarius: 'Acuario',
  pisces: 'Piscis',
}
const ES_PLANETS: Partial<Record<PlanetKey, string>> = {
  mercury: 'Mercurio',
  jupiter: 'Júpiter',
  saturn: 'Saturno',
  uranus: 'Urano',
  neptune: 'Neptuno',
  pluto: 'Plutón',
}

const capitalize = (key: string) => key.charAt(0).toUpperCase() + key.slice(1)

/** 星座名：en 同出生星盘（首字母大写的 key），es 西语。年运页免费区与服务端复算共用 */
export function westSignName(locale: string, sign: SignKey): string {
  return locale === 'es' ? ES_SIGNS[sign] : capitalize(sign)
}

/** 行星名（年运用到的水星与木星至冥王星）：en 同出生星盘，es 西语 */
export function westPlanetName(locale: string, planet: PlanetKey): string {
  return locale === 'es' ? (ES_PLANETS[planet] ?? planet) : capitalize(planet)
}
