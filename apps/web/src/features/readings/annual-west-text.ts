import { sectionBody } from './annual-months.ts'

/**
 * 西方站年度详批 `annual-west` 正文的机械检查（west-samples-r1 复核汇总第 1–4 条）：只用于评测与生成后的 warn 日志，
 * 不改写、不拒绝（evals/readings-annual-west/checks.ts 与 generate.ts 共用）。只读 v1 与 v2 数据共有的字段
 * （个人数的 value / master / root、水逆与慢行星的 from / to / signs / houses），v1 与 v2 的输出用同一把尺比较。
 *
 * - `masterNumberIssues`：主数年（月）不写成根数：「a 4 year」「the 4 year」「año de raíz 4」「un año 4」「22/4」「11/2」
 *   （「Personal Year 4」「año personal 4」已由 annual-months.ts 的 `westMonthPairs` 拦）。
 * - `retrogradeEndIssues`：提到某段水逆的起点（「early June」）时同一句也写到终点（「early July」）；
 *   不写「21-day Mercury retrograde」「retrógrado de 21 días」（月内天数被写成整段长度）。
 * - `houseSpanIssues`：一段星座跨两宫以上时，写到该段的宫位就要写全（es 候选「Virgo y la casa 3」漏 2 宫）。
 * - `monthParagraphIssues`：逐月每节三到五句、不用分号。
 */

type Labeled = { readonly value: number; readonly master: boolean; readonly root?: number }
type Segment = { readonly sign: string; readonly from?: string; readonly to?: string }

export interface WestTextData {
  readonly personalYear: Labeled
  readonly months: readonly { readonly personalMonth: Labeled }[]
  readonly slowPlanets: readonly {
    readonly planet: string
    readonly signs: readonly (Segment & { readonly houses: readonly string[] | null })[]
  }[]
  readonly mercuryRetrogrades: readonly {
    readonly from: string
    readonly to: string
    readonly signs: readonly string[]
    readonly houses: readonly string[] | null
  }[]
}

/** 去掉标题行的正文 */
const bodyLines = (text: string) =>
  text
    .split('\n')
    .filter((line) => !/^#{1,6}[ \t]/.test(line))
    .join('\n')

/** 按句拆分：句末「. ! ?」后接空白，或换行 */
function sentences(text: string): string[] {
  return bodyLines(text)
    .split('\n')
    .flatMap((line) => line.split(/(?<=[.!?])\s+/))
    .map((s) => s.trim())
    .filter(Boolean)
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const clip = (text: string, index: number, length: number) =>
  text
    .slice(Math.max(0, index - 20), index + length + 20)
    .replace(/\s+/g, ' ')
    .trim()

// ---------- 1. 主数写法 ----------

export interface MasterNumberIssue {
  readonly kind: 'root-year' | 'slash'
  readonly text: string
}

/** 主数年的根数写法（「a 4 year」「año de raíz 4」）与任何主数的「主数/根数」并写（「22/4」「11/2」） */
export function masterNumberIssues(
  text: string,
  locale: string,
  data: Pick<WestTextData, 'personalYear' | 'months'>,
): MasterNumberIssue[] {
  const body = bodyLines(text)
  const issues: MasterNumberIssue[] = []
  const year = data.personalYear
  if (year.master && year.root !== undefined) {
    const r = year.root
    const patterns =
      locale === 'es'
        ? [
            new RegExp(`\\baño\\s+de\\s+raíz\\s+${r}\\b`, 'giu'),
            new RegExp(`\\b(?:un|el|este|tu|su)\\s+año\\s+${r}\\b`, 'giu'),
          ]
        : [
            new RegExp(`\\b(?:a|an|the|this|your)\\s+${r}[- ]year\\b`, 'giu'),
            new RegExp(`\\b(?:a|the|this|your)\\s+root[- ]${r}\\s+year\\b`, 'giu'),
          ]
    for (const re of patterns)
      for (const m of body.matchAll(re))
        issues.push({ kind: 'root-year', text: clip(body, m.index ?? 0, m[0].length) })
  }
  const masters = new Set(
    [year, ...data.months.map((m) => m.personalMonth)]
      .filter((n) => n.master && n.root !== undefined)
      .map((n) => `${n.value}/${n.root}`),
  )
  for (const pair of masters)
    for (const m of body.matchAll(new RegExp(`(?<![\\d/])${escapeRe(pair)}(?![\\d/])`, 'g')))
      issues.push({ kind: 'slash', text: clip(body, m.index ?? 0, m[0].length) })
  return issues
}

// ---------- 2. 水逆起止 ----------

export interface RetrogradeEndIssue {
  readonly kind: 'start-only' | 'length'
  /** 第几段水逆（0 起）；`length` 为 -1 */
  readonly window: number
  readonly text: string
}

const RETROGRADE_LENGTH: Readonly<Record<string, RegExp>> = {
  en: /\b\d{1,2}[- ]day\s+(?:(?:period|window|stretch)\s+of\s+)?(?:Mercury\s+)?retrograde\b/giu,
  es: /\bretr[oó]grad[oa]\s+de\s+\d{1,2}\s+d[ií]as\b/giu,
}

/**
 * 写到某段水逆起点（数据的 from，如「early June」「principios de junio」）的句子要同时写到终点；
 * 同一句里写到某颗慢行星、且该行星某段的 from / to 恰是同一说法时不算（讲的是行星进出星座）。
 */
export function retrogradeEndIssues(
  text: string,
  locale: string,
  data: Pick<WestTextData, 'mercuryRetrogrades' | 'slowPlanets'>,
): RetrogradeEndIssue[] {
  const issues: RetrogradeEndIssue[] = []
  const list = sentences(text)
  data.mercuryRetrogrades.forEach((w, index) => {
    const from = w.from.toLowerCase()
    const to = w.to.toLowerCase()
    if (from === to) return
    const planets = data.slowPlanets.filter((p) =>
      p.signs.some((s) => s.from?.toLowerCase() === from || s.to?.toLowerCase() === from),
    )
    for (const sentence of list) {
      const lower = sentence.toLowerCase()
      if (!lower.includes(from) || lower.includes(to)) continue
      if (planets.some((p) => new RegExp(`\\b${escapeRe(p.planet)}\\b`, 'iu').test(sentence)))
        continue
      issues.push({ kind: 'start-only', window: index, text: sentence.slice(0, 160) })
    }
  })
  const length = RETROGRADE_LENGTH[locale]
  if (length)
    for (const m of bodyLines(text).matchAll(length))
      issues.push({ kind: 'length', window: -1, text: m[0] })
  return issues
}

// ---------- 3. 跨宫全列 ----------

export interface HouseSpanIssue {
  readonly planet: string
  readonly sign: string
  readonly found: readonly number[]
  readonly expected: readonly number[]
}

const SIGN_NAMES: Readonly<Record<string, readonly string[]>> = {
  en: [
    'Aries',
    'Taurus',
    'Gemini',
    'Cancer',
    'Leo',
    'Virgo',
    'Libra',
    'Scorpio',
    'Sagittarius',
    'Capricorn',
    'Aquarius',
    'Pisces',
  ],
  es: [
    'Aries',
    'Tauro',
    'Géminis',
    'Cáncer',
    'Leo',
    'Virgo',
    'Libra',
    'Escorpio',
    'Sagitario',
    'Capricornio',
    'Acuario',
    'Piscis',
  ],
}

const houseNumber = (label: string) => Number(label.match(/\d+/)?.[0])

/** 一段文字里写到的宫位号：en「2nd house」「2nd and 3rd houses」，es「casa 2」「casas 2 y 3」「la casa 2 y luego la casa 3」 */
export function housesIn(span: string, locale: string): number[] {
  if (locale === 'es') {
    const at = span.search(/\bcasas?\b/iu)
    if (at === -1) return []
    return [...span.slice(at).matchAll(/\b(\d{1,2})\b/g)].map((m) => Number(m[1]))
  }
  if (!/\bhouses?\b/iu.test(span)) return []
  return [...span.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)\b/g)].map((m) => Number(m[1]))
}

/**
 * 句子写到行星与它某段星座（该段跨两宫以上）时，从星座名到下一个星座名或句末之间写到的宫位：
 * 写到了该段的宫位却没写全时记一条（只写星座、不写宫位的不算）。
 */
export function houseSpanIssues(
  text: string,
  locale: string,
  data: Pick<WestTextData, 'slowPlanets'>,
): HouseSpanIssue[] {
  const signs = SIGN_NAMES[locale] ?? SIGN_NAMES.en ?? []
  const anySign = new RegExp(`\\b(?:${signs.join('|')})\\b`, 'gu')
  const issues: HouseSpanIssue[] = []
  const list = sentences(text)
  for (const planet of data.slowPlanets)
    for (const segment of planet.signs) {
      const expected = (segment.houses ?? []).map(houseNumber)
      if (expected.length < 2) continue
      const planetRe = new RegExp(`\\b${escapeRe(planet.planet)}\\b`, 'u')
      const signRe = new RegExp(`\\b${escapeRe(segment.sign)}\\b`, 'gu')
      for (const sentence of list) {
        if (!planetRe.test(sentence)) continue
        for (const m of sentence.matchAll(signRe)) {
          const start = (m.index ?? 0) + m[0].length
          anySign.lastIndex = start
          const next = anySign.exec(sentence)
          const found = housesIn(sentence.slice(start, next ? next.index : undefined), locale)
          if (!found.some((n) => expected.includes(n))) continue
          if (expected.every((n) => found.includes(n))) continue
          issues.push({ planet: planet.planet, sign: segment.sign, found, expected })
        }
      }
    }
  return issues
}

// ---------- 4. 逐月段落 ----------

export const MONTH_SENTENCES = { min: 3, max: 5 } as const

/** 句数：句末「. ! ?」后接空白或结尾 */
export function sentenceCount(body: string): number {
  const text = body.replace(/\s+/g, ' ').trim()
  if (!text) return 0
  return Math.max(text.match(/[.!?](?=\s|$)/g)?.length ?? 0, 1)
}

export interface MonthParagraphIssue {
  /** 第几个小节（0 起） */
  readonly index: number
  readonly sentences: number
  readonly semicolons: number
}

/** 逐月章每个小节：句数不在三到五句、或用了分号 */
export function monthParagraphIssues(text: string, title: string): MonthParagraphIssue[] {
  return sectionBody(text, title)
    .split(/^###[ \t]+/m)
    .slice(1)
    .flatMap((part, index) => {
      const newline = part.indexOf('\n')
      const body = newline === -1 ? '' : part.slice(newline + 1)
      const count = sentenceCount(body)
      const semicolons = body.match(/;/g)?.length ?? 0
      return count < MONTH_SENTENCES.min || count > MONTH_SENTENCES.max || semicolons > 0
        ? [{ index, sentences: count, semicolons }]
        : []
    })
}

// ---------- 汇总（生成后日志） ----------

export interface WestTextIssues {
  readonly masterNumber: readonly MasterNumberIssue[]
  readonly retrogradeEnds: readonly RetrogradeEndIssue[]
  readonly houseSpan: readonly HouseSpanIssue[]
  readonly monthParagraphs: readonly MonthParagraphIssue[]
}

export function westTextIssues(
  text: string,
  locale: string,
  title: string,
  data: WestTextData,
): WestTextIssues {
  return {
    masterNumber: masterNumberIssues(text, locale, data),
    retrogradeEnds: retrogradeEndIssues(text, locale, data),
    houseSpan: houseSpanIssues(text, locale, data),
    monthParagraphs: monthParagraphIssues(text, title),
  }
}
