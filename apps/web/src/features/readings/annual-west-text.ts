import { sectionBody } from './annual-months.ts'

/**
 * 西方站年度详批 `annual-west` 正文的机械检查（west-samples-r1 复核汇总第 1–4 条）：只用于评测与生成后的 warn 日志，
 * 不改写、不拒绝（evals/readings-annual-west/checks.ts 与 generate.ts 共用）。只读 v1 与 v2 数据共有的字段
 * （个人数的 value / master / root、水逆与慢行星的 from / to / signs / houses），v1 与 v2 的输出用同一把尺比较。
 *
 * - `masterNumberIssues`：个人年（月）数本身不写成根数：「Personal Year 4」「año personal 4」「Personal Year 22/4」「Personal Month 11/2」；
 *   其他数字短语（「a 4-year plan」）不算。
 * - `retrogradeEndIssues`：水逆语境里提到某段水逆的起点（「early June」）时同一句也写到终点（「early July」）；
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

/**
 * 缩写里的点不算句末：「p. ej.」「e.g.」「i.e.」的中间点一律遮住，「etc.」「aprox.」等的末尾点后接小写、逗号或数字时遮住
 * （换成等宽的「․」，不改变长度）。
 */
export function maskAbbreviations(text: string): string {
  const dot = (m: string) => m.replace(/\./g, '\u2024')
  return text
    .replace(/\b[Pp]\.\s?[Ee]j\./gu, (m) => dot(m.slice(0, -1)) + m.slice(-1))
    .replace(/\b[Ee]\.\s?[Gg]\./gu, (m) => dot(m.slice(0, -1)) + m.slice(-1))
    .replace(/\b[Ii]\.\s?[Ee]\./gu, (m) => dot(m.slice(0, -1)) + m.slice(-1))
    .replace(
      /\b(?:ej|[Gg]|[Ee]|etc|aprox|approx|vs|Sr|Sra|Dr|Dra)\.(?=\s*[a-záéíóúñü,;:(\d])/gu,
      dot,
    )
}

/** 按句拆分：句末「. ! ?」后接空白，或换行（缩写不算句末） */
function sentences(text: string): string[] {
  return maskAbbreviations(bodyLines(text))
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

/**
 * 把个人年（月）数本身写成根数的说法：主数年的「Personal Year 4」「año personal 4」，以及个人年、主数个人月写成
 * 「主数/根数」（「Personal Year 22/4」「the 22/4 year」「año personal 22/4」「Personal Month 11/2」）。
 * 只认个人年、个人月这个说法本身，不碰其他数字短语（「a 4-year plan」不算）。
 */
export function masterNumberIssues(
  text: string,
  locale: string,
  data: Pick<WestTextData, 'personalYear' | 'months'>,
): MasterNumberIssue[] {
  const body = bodyLines(text)
  const issues: MasterNumberIssue[] = []
  const es = locale === 'es'
  const yearTerm = es ? 'año\\s+personal' : 'Personal\\s+Year'
  const monthTerm = es ? 'mes\\s+personal' : 'Personal\\s+Month'
  const push = (kind: MasterNumberIssue['kind'], re: RegExp) => {
    for (const m of body.matchAll(re))
      issues.push({ kind, text: clip(body, m.index ?? 0, m[0].length) })
  }
  const year = data.personalYear
  if (year.master && year.root !== undefined) {
    const { value: v, root: r } = year
    push('root-year', new RegExp(`\\b${yearTerm}\\s+${r}\\b(?!\\s*\\/)`, 'giu'))
    const slash = `${v}\\s*\\/\\s*${r}\\b`
    push('slash', new RegExp(`\\b${yearTerm}\\s+${slash}`, 'giu'))
    push(
      'slash',
      es
        ? new RegExp(`\\b(?:un|el|este|tu|su)\\s+año\\s+${slash}`, 'giu')
        : new RegExp(`\\b(?:a|the|this|your)\\s+${slash}\\s+(?:Personal\\s+)?Year\\b`, 'giu'),
    )
  }
  const masterMonths = new Set(
    data.months
      .map((m) => m.personalMonth)
      .filter((n) => n.master && n.root !== undefined)
      .map((n) => `${n.value}\\s*\\/\\s*${n.root}\\b`),
  )
  for (const slash of masterMonths) push('slash', new RegExp(`\\b${monthTerm}\\s+${slash}`, 'giu'))
  return issues
}

// ---------- 2. 水逆起止 ----------

export interface RetrogradeEndIssue {
  readonly kind: 'start-only' | 'length'
  /** 第几段水逆（0 起）；`length` 为 -1 */
  readonly window: number
  readonly text: string
}

/** 水逆语境：同一句写到水星或逆行 */
const RETROGRADE_CONTEXT: Readonly<Record<string, RegExp>> = {
  en: /\b(?:Mercury|retrograde)\b/iu,
  es: /\b(?:Mercurio|retr[oó]grad)/iu,
}

const RETROGRADE_LENGTH: Readonly<Record<string, RegExp>> = {
  en: /\b\d{1,2}[- ]day\s+(?:(?:period|window|stretch)\s+of\s+)?(?:Mercury\s+)?retrograde\b/giu,
  es: /\bretr[oó]grad[oa]\s+de\s+\d{1,2}\s+d[ií]as\b/giu,
}

/**
 * 在水逆语境里（同一句写到水星或逆行）写到某段水逆起点（数据的 from，如「early June」「principios de junio」）的句子
 * 要同时写到终点；同一句里写到某颗慢行星、且该行星某段的 from / to 恰是同一说法时不算（讲的是行星进出星座）。
 */
export function retrogradeEndIssues(
  text: string,
  locale: string,
  data: Pick<WestTextData, 'mercuryRetrogrades' | 'slowPlanets'>,
): RetrogradeEndIssue[] {
  const issues: RetrogradeEndIssue[] = []
  const context = RETROGRADE_CONTEXT[locale] ?? RETROGRADE_CONTEXT.en
  const list = sentences(text).filter((sentence) => context?.test(sentence))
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

const EN_ORDINALS = [
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
  'eleventh',
  'twelfth',
]
const ES_ORDINALS = [
  'primera',
  'segunda',
  'tercera',
  'cuarta',
  'quinta',
  'sexta',
  'séptima',
  'octava',
  'novena',
  'décima',
  'undécima',
  'duodécima',
]
const EN_ORD = `(?:\\d{1,2}(?:st|nd|rd|th)|${EN_ORDINALS.join('|')})`
/** en 宫位短语：「2nd house」「second and 3rd houses」「2nd, 3rd and 4th houses」 */
const EN_HOUSE_PHRASE = new RegExp(
  `\\b${EN_ORD}(?:\\s*,\\s*(?:and\\s+)?(?:then\\s+)?(?:the\\s+|your\\s+)?${EN_ORD}|\\s+(?:and|or|to)\\s+(?:then\\s+)?(?:the\\s+|your\\s+)?${EN_ORD})*\\s+houses?\\b`,
  'giu',
)
/** es 宫位短语：「casa 2」「casas 2 y 3」「segunda casa」 */
const ES_HOUSE_PHRASE = new RegExp(
  `\\bcasas?\\s+\\d{1,2}(?:\\s*(?:,|y|e|o)\\s*\\d{1,2})*\\b|\\b(?:${ES_ORDINALS.join('|')})\\s+casa\\b`,
  'giu',
)

const ordinalNumber = (word: string, ordinals: readonly string[]) => {
  const digits = word.match(/\d+/)?.[0]
  return digits ? Number(digits) : ordinals.indexOf(word.toLowerCase()) + 1
}

/**
 * 一段文字里写到的宫位号，只取宫位语境里的数字与序数词（个人月数等其他数字不算）：
 * en「2nd house」「second and 3rd houses」，es「casa 2」「casas 2 y 3」「la casa 2 y luego la casa 3」「segunda casa」
 */
export function housesIn(span: string, locale: string): number[] {
  if (locale === 'es')
    return [...span.matchAll(ES_HOUSE_PHRASE)].flatMap((m) =>
      [...m[0].matchAll(new RegExp(`\\d{1,2}|${ES_ORDINALS.join('|')}`, 'giu'))].map((n) =>
        ordinalNumber(n[0], ES_ORDINALS),
      ),
    )
  return [...span.matchAll(EN_HOUSE_PHRASE)].flatMap((m) =>
    [...m[0].matchAll(new RegExp(EN_ORD, 'giu'))].map((n) => ordinalNumber(n[0], EN_ORDINALS)),
  )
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
  const text = maskAbbreviations(body.replace(/\s+/g, ' ').trim())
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
