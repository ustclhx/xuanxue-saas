import { chartHouses, type PlanetKey, type SignKey } from '@xuanxue/astro/chart'
import { isValidTimeZone, localToUtc } from '@xuanxue/astro/places'
import { type TransitChart, type YearTransits, yearTransits } from '@xuanxue/astro/transits'
import { AppError } from '@xuanxue/shared'
import { z } from 'zod'
import { pointName, signName } from '../west-content/natal-chart/copy.ts'
import { MIN_YEAR, ordinal } from '../west-content/natal-chart/model.ts'
import { ANNUAL_REPORT_YEAR } from './annual-report.ts'
import {
  type AnnualWestYear,
  annualWestYear,
  type MonthOutlook,
  retrogradeDaysIn,
  type WestNumber,
  westMonthHeading,
  westMonthName,
  westPlanetName,
  westSignName,
} from './annual-west-data.ts'

/**
 * 西方站年度详批 `annual-west` 的服务端复算（annual-report-2027 design 决策 7）：
 * 年份固定为 ANNUAL_REPORT_YEAR；生日 → 生命灵数、个人年、12 个个人月（每月带照抄用的小节标题与顺逆标记）；
 * 该年行运 `yearTransits`：慢行星所在星座段与水逆窗口，有出生时间与地点时另给本命宫位。
 * 进入提示词的结果已写成本语言标签（en / es），只含月份、星座、宫位与数字，不含出生日期、地名或坐标；
 * 时刻只精确到「上旬 / 中旬 / 下旬 + 月」，报告不写具体日期（compliance.ts 的日期预言规则）。
 */

/** 数据算法或字段变化时递增，记入 `reading.engine_version` */
export const ANNUAL_WEST_DATA_VERSION = 'annual-west.1'
/**
 * v2 数据档（提示词 annual-west.v2，west-samples-r1 复核共性问题）：个人年与个人月另给照抄的写法 `name`
 * 与主数的根数说法 `rootName`（主数被写成「Personal Year 4」「a 4 year」「22/4」）；每月的水逆行写明
 * 「本月有 n 天落在 <起> 至 <止> 的水逆里」（「21 天」被读成整段长度）；水逆窗口给出照抄的完整起止 `window`
 * 与从开始到结束逆行依次经过的全部宫位（不只首尾）。
 */
export const ANNUAL_WEST_DATA_VERSION_2 = 'annual-west.2'

const int = z.number().int()
export const annualWestInputSchema = z
  .object({
    year: int.min(MIN_YEAR).max(9999),
    month: int.min(1).max(12),
    day: int.min(1).max(31),
    hour: int.min(0).max(23).optional(),
    minute: int.min(0).max(59).optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    timeZone: z.string().min(1).max(64).optional(),
    houseSystem: z.enum(['placidus', 'whole-sign']).default('placidus'),
  })
  .refine((v) => (v.hour === undefined) === (v.minute === undefined), {
    message: 'hour and minute go together',
  })
  .refine(
    (v) =>
      [v.latitude, v.longitude, v.timeZone].every((x) => x === undefined) ||
      [v.latitude, v.longitude, v.timeZone].every((x) => x !== undefined),
    { message: 'latitude, longitude and timeZone go together' },
  )

export type AnnualWestInput = z.infer<typeof annualWestInputSchema>

function invalid(field: string, code: string): never {
  throw new AppError('INVALID_READING_INPUT', 'Invalid reading input', {
    status: 400,
    details: { issues: [{ field, code }] },
  })
}

const round4 = (value: number) => Math.round(value * 10_000) / 10_000

/**
 * 校验并规范化输入。宫位要同时知道出生时间与地点：只给其中之一时另一项不参与计算，
 * 规范化后的输入也去掉它，同一份有效资料只对应一个输入哈希。
 */
export function parseAnnualWestInput(raw: unknown, now: Date) {
  const parsed = annualWestInputSchema.safeParse(raw)
  if (!parsed.success) invalid('input', 'schema')
  const data = parsed.data
  const check = new Date(Date.UTC(data.year, data.month - 1, data.day))
  if (check.getUTCMonth() !== data.month - 1 || check.getUTCDate() !== data.day)
    invalid('birthDate', 'invalid')
  if (check.getTime() > now.getTime() + 86_400_000) invalid('birthDate', 'future')
  const birth = { year: data.year, month: data.month, day: data.day }
  const timed =
    data.hour !== undefined &&
    data.latitude !== undefined &&
    data.longitude !== undefined &&
    data.timeZone !== undefined
  if (!timed) return { input: birth, birth, place: null }
  if (!isValidTimeZone(data.timeZone as string)) invalid('timeZone', 'unknown')
  const place = {
    hour: data.hour as number,
    minute: data.minute ?? 0,
    latitude: round4(data.latitude as number),
    longitude: round4(data.longitude as number),
    timeZone: data.timeZone as string,
    houseSystem: data.houseSystem,
  }
  return { input: { ...birth, ...place }, birth, place }
}

/** 有出生时间与地点时的本命宫头（与出生星盘同一算法与宫位制，高纬度改整宫制） */
function natalHouses(
  birth: { year: number; month: number; day: number },
  place: NonNullable<ReturnType<typeof parseAnnualWestInput>['place']>,
) {
  const { utcMs } = localToUtc({ ...birth, hour: place.hour, minute: place.minute }, place.timeZone)
  return chartHouses(utcMs, place.latitude, place.longitude, place.houseSystem).houses
}

// ---------- 本语言标签 ----------

interface Labels {
  sign(key: SignKey): string
  planet(key: PlanetKey): string
  house(n: number): string
  /** 某时刻落在哪个月的上旬、中旬或下旬（UTC） */
  when(utcMs: number): string
  yearStart: string
  yearEnd: string
  outlook: Record<MonthOutlook, string>
  retrograde(days: number): string
  houseSystem(system: 'placidus' | 'whole-sign'): string
  highLatitude: string
  noHouses: string
  /** v2：个人年、个人月的照抄写法与主数根数的说法 */
  yearName(value: number): string
  monthName(value: number): string
  rootName(root: number): string
  /** v2：水逆窗口的完整起止 */
  window(from: string, to: string): string
  /** v2：本月落在某段水逆里的天数（连同该段的完整起止） */
  retrogradeIn(days: number, window: string): string
  and: string
}

const part = (utcMs: number) => {
  const day = new Date(utcMs).getUTCDate()
  return day <= 10 ? 0 : day <= 20 ? 1 : 2
}

const LABELS: Record<'en' | 'es', Labels> = {
  en: {
    sign: signName,
    planet: pointName,
    house: (n) => `${ordinal(n)} house`,
    when: (ms) =>
      `${['early', 'mid', 'late'][part(ms)]} ${westMonthName('en', new Date(ms).getUTCMonth() + 1)}`,
    yearStart: 'already there at the start of the year',
    yearEnd: 'still there at the end of the year',
    outlook: {
      smooth: 'smooth-month candidate',
      careful: 'careful-month candidate',
      neutral: 'neither',
    },
    retrograde: (days) =>
      days === 0 ? 'none' : `${days} ${days === 1 ? 'day' : 'days'} of Mercury retrograde`,
    houseSystem: (system) => (system === 'placidus' ? 'Placidus' : 'Whole sign'),
    highLatitude: 'Born above 66° latitude, so whole-sign houses are used instead of Placidus.',
    noHouses: 'No birth time and place: houses are unknown, so transits are given by sign only.',
    yearName: (value) => `Personal Year ${value}`,
    monthName: (value) => `Personal Month ${value}`,
    rootName: (root) => `its root, ${root}`,
    window: (from, to) => `from ${from} to ${to}`,
    retrogradeIn: (days, window) =>
      `${days} of this month's ${days === 1 ? 'days falls' : 'days fall'} inside the Mercury retrograde that runs ${window}`,
    and: 'and',
  },
  es: {
    sign: (key) => westSignName('es', key),
    planet: (key) => westPlanetName('es', key),
    house: (n) => `casa ${n}`,
    when: (ms) =>
      `${['principios', 'mediados', 'finales'][part(ms)]} de ${westMonthName('es', new Date(ms).getUTCMonth() + 1).toLowerCase()}`,
    yearStart: 'ya está ahí al comenzar el año',
    yearEnd: 'sigue ahí al terminar el año',
    outlook: {
      smooth: 'candidato a mes más fluido',
      careful: 'candidato a mes de más atención',
      neutral: 'ninguno',
    },
    retrograde: (days) =>
      days === 0 ? 'ninguno' : `${days} ${days === 1 ? 'día' : 'días'} de Mercurio retrógrado`,
    houseSystem: (system) => (system === 'placidus' ? 'Placidus' : 'Signos enteros'),
    highLatitude:
      'Nacimiento por encima de los 66° de latitud: se usan casas de signos enteros en lugar de Placidus.',
    noHouses:
      'Sin hora y lugar de nacimiento: las casas no se conocen, así que los tránsitos se dan solo por signo.',
    yearName: (value) => `año personal ${value}`,
    monthName: (value) => `mes personal ${value}`,
    rootName: (root) => `su raíz, el ${root}`,
    window: (from, to) => `de ${from} a ${to}`,
    retrogradeIn: (days, window) =>
      `${days} ${days === 1 ? 'día de este mes cae' : 'días de este mes caen'} dentro del Mercurio retrógrado que va ${window}`,
    and: 'y',
  },
}

const numberLabel = (n: WestNumber | Omit<WestNumber, 'root'>) =>
  'root' in n ? { value: n.value, master: n.master, root: n.root } : n

/** v2 的个人数：数值、是否主数、根数，另给照抄的写法；主数另给根数的说法（不另成一个「个人年 N」） */
const namedNumber = (n: WestNumber, name: (value: number) => string, l: Labels) => ({
  value: n.value,
  master: n.master,
  root: n.root,
  name: name(n.value),
  ...(n.master ? { rootName: l.rootName(n.root) } : {}),
})

/**
 * 水逆从开始到结束逆行依次经过的本命宫位：逆行时黄经递减，宫位从开始宫倒数到结束宫（12 之后回到 1 的反向）。
 * 引擎只给首尾两宫，中间的宫在这里补齐（高纬度小宫时一段逆行可跨三宫）。
 */
export function retrogradeHouseRun(start: number, end: number): number[] {
  const run = [start]
  let h = start
  while (h !== end && run.length < 12) {
    h = h === 1 ? 12 : h - 1
    run.push(h)
  }
  return run
}

/** 进入提示词的年运数据（本语言标签，模型照抄）；`v2` 为数据档 annual-west.2（见 ANNUAL_WEST_DATA_VERSION_2） */
export function annualWestResult(
  locale: 'en' | 'es',
  data: AnnualWestYear,
  transits: YearTransits,
  houses: { system: 'placidus' | 'whole-sign'; highLatitudeFallback: boolean } | null,
  v2 = false,
) {
  const l = LABELS[locale]
  const houseList = (list: readonly number[] | null) => list?.map(l.house) ?? null
  const windows = transits.mercuryRetrogrades.map((m) =>
    l.window(l.when(m.startMs), l.when(m.endMs)),
  )
  const retrogradeLine = (month: number, total: number) => {
    if (total === 0 || !v2) return l.retrograde(total)
    const parts = transits.mercuryRetrogrades.flatMap((w, i) => {
      const days = retrogradeDaysIn([w], data.year, month)
      return days > 0 ? [l.retrogradeIn(days, windows[i] ?? '')] : []
    })
    return parts.join(` ${l.and} `)
  }
  return {
    reportYear: data.year,
    lifePath: numberLabel(data.lifePath),
    personalYear: v2
      ? namedNumber(data.personalYear, l.yearName, l)
      : numberLabel(data.personalYear),
    birthTimeAndPlaceKnown: houses !== null,
    houseSystem: houses ? l.houseSystem(houses.system) : null,
    houseSystemNote: houses ? (houses.highLatitudeFallback ? l.highLatitude : null) : l.noHouses,
    months: data.months.map((m) => ({
      heading: westMonthHeading(locale, m.month, m.personalMonth.value),
      month: westMonthName(locale, m.month),
      personalMonth: v2
        ? namedNumber(m.personalMonth, l.monthName, l)
        : numberLabel(m.personalMonth),
      mercuryRetrograde: retrogradeLine(m.month, m.mercuryRetrogradeDays),
      outlook: l.outlook[m.outlook],
    })),
    slowPlanets: transits.planets.map(({ planet, segments }) => ({
      planet: l.planet(planet),
      signs: segments.map((s) => ({
        sign: l.sign(s.sign),
        from: s.enteredInYear ? l.when(s.startMs) : l.yearStart,
        to: s.leftInYear ? l.when(s.endMs) : l.yearEnd,
        ...(s.enteredRetrograde ? { retrogradeReentry: true } : {}),
        houses: houseList(s.houses),
      })),
    })),
    mercuryRetrogrades: transits.mercuryRetrogrades.map((m, i) => ({
      from: l.when(m.startMs),
      to: l.when(m.endMs),
      ...(v2 ? { window: windows[i] } : {}),
      signs: m.signs.map(l.sign),
      houses: m.houses
        ? houseList(
            v2
              ? retrogradeHouseRun(m.houses.start, m.houses.end)
              : m.houses.start === m.houses.end
                ? [m.houses.start]
                : [m.houses.start, m.houses.end],
          )
        : null,
    })),
  }
}

/** `annual-west` 的复算：生日必填；出生时间与地点都给出时才有宫位；`v2` 为数据档 annual-west.2 */
export function recomputeAnnualWest(raw: unknown, now: Date, locale: string, v2 = false) {
  const { input, birth, place } = parseAnnualWestInput(raw, now)
  const houses = place ? natalHouses(birth, place) : null
  const chart: TransitChart = houses ? { houses } : null
  const transits = yearTransits(chart, ANNUAL_REPORT_YEAR)
  const data = annualWestYear(birth, transits)
  return {
    input,
    engineVersion: v2 ? ANNUAL_WEST_DATA_VERSION_2 : ANNUAL_WEST_DATA_VERSION,
    result: annualWestResult(locale === 'es' ? 'es' : 'en', data, transits, houses, v2),
  }
}

/**
 * 解锁卡示例段落的虚构命盘：生日 1990-05-15，时间与地点同出生星盘样例（10:30 里斯本）。
 * 段落里的个人年、顺畅月、水逆窗口与土星落宫都按报告年（`ANNUAL_REPORT_YEAR`）复算生成，换年时随之更新。
 */
export const ANNUAL_WEST_SAMPLE_INPUT = {
  year: 1990,
  month: 5,
  day: 15,
  hour: 10,
  minute: 30,
  latitude: 38.7223,
  longitude: -9.1393,
  timeZone: 'Europe/Lisbon',
} as const

const listOf = (items: readonly string[], and: string) =>
  items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} ${and} ${items.at(-1)}`

const sampleCache = new Map<string, string>()

/** `annual-west` 解锁卡的示例段落（en / es），首次读取时复算一次并缓存 */
export function annualWestSample(locale: 'en' | 'es'): string {
  const cached = sampleCache.get(locale)
  if (cached) return cached
  const { result } = recomputeAnnualWest(
    ANNUAL_WEST_SAMPLE_INPUT,
    new Date(Date.UTC(ANNUAL_REPORT_YEAR, 0, 1)),
    locale,
  )
  const l = LABELS[locale]
  const es = locale === 'es'
  const py = result.personalYear
  const root = 'root' in py ? py.root : py.value
  const smooth = result.months
    .filter((m) => m.outlook === l.outlook.smooth)
    .slice(0, 2)
    .map((m, i) =>
      es
        ? `${i === 0 ? m.month : m.month.toLowerCase()} (mes personal ${m.personalMonth.value})`
        : `${m.month} (Personal Month ${m.personalMonth.value})`,
    )
  const windows = result.mercuryRetrogrades.map((w) =>
    es ? `de ${w.from} a ${w.to}` : `from ${w.from} to ${w.to}`,
  )
  const saturn = result.slowPlanets.find((p) => p.planet === l.planet('saturn'))?.signs[0]
  const parts = es
    ? [
        `En esta carta de muestra (nacimiento ficticio: 15 de mayo de 1990), ${result.reportYear} es un año personal ${py.value}${py.master ? `, número maestro que se reduce a ${root}` : ''}.`,
        smooth.length === 0
          ? ''
          : smooth.length === 1
            ? `${smooth[0]} destaca como mes más fluido.`
            : `${listOf(smooth, 'y')} destacan como meses más fluidos.`,
        `Mercurio retrógrado va ${listOf(windows, 'y')}: semanas para confirmar planes.`,
        saturn?.houses?.[0]
          ? `Con hora y lugar de nacimiento (aquí, Lisboa), Saturno en ${saturn.sign} recorre la ${saturn.houses[0]}.`
          : '',
      ]
    : [
        `In this sample chart, a fictional birth date of May 15, 1990 brings a Personal Year ${py.value} in ${result.reportYear}${py.master ? `, a master number that reduces to ${root}` : ''}.`,
        smooth.length === 0
          ? ''
          : smooth.length === 1
            ? `${smooth[0]} stands out as a smoother month.`
            : `${listOf(smooth, 'and')} stand out as smoother months.`,
        `Mercury retrograde runs ${listOf(windows, 'and')}, weeks for double-checking plans.`,
        saturn?.houses?.[0]
          ? `With a birth time and place (here, Lisbon), Saturn in ${saturn.sign} moves through the ${saturn.houses[0]}.`
          : '',
      ]
  const text = parts.filter(Boolean).join(' ')
  sampleCache.set(locale, text)
  return text
}
