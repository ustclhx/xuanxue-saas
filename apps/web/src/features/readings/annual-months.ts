import { yearMonths } from '@xuanxue/bazi'
import {
  ANNUAL_REPORT_YEAR,
  EN_MONTH_NAMES,
  type MonthGanzhi,
  monthGanzhi,
  monthHeading,
} from './annual-report.ts'
import { ES_MONTH_NAMES } from './annual-west-data.ts'

/**
 * 年度详批的逐月检查（annual-report-2027 spec「月份一致」），分两层：
 *
 * 1. 结构（`annualMonthStructure`）：生成结算前的验收用，不通过即全额释放预扣。只看逐月章的结构，不解析正文：
 *    恰好十二个三级标题，每个与 `monthHeading` 按数据生成的标题逐字相同（不许另加旁注），每节有正文。
 * 2. 正文配对（`annualMonthPairs`）：只用于评测与生成后的 warn 日志，不改写、不拒绝。自由文本的月份语境靠规则判不完，
 *    放进结算会误拒正确写法；这里按已知写法尽量查出配错的公历月与流月干支，已知的误报与漏报写在测试里。
 */

/** 年度详批提示词中逐月章的序号（五种语言的 sections 顺序相同） */
export const ANNUAL_MONTHS_SECTION_INDEX = 5

/** 每个流月小节去掉空白后的最少字数：提示词要求三到五句，低于这个数视为空节或被截断 */
export const MIN_MONTH_BODY_CHARS = 20

/** 某个二级章节的正文（到下一个二级标题为止）；没有该章节时为空字符串 */
export function sectionBody(markdown: string, title: string): string {
  const lines = markdown.split('\n')
  const start = lines.findIndex((line) => /^##[ \t]/.test(line) && line.includes(title))
  if (start === -1) return ''
  const next = lines.slice(start + 1).findIndex((line) => /^##[ \t]/.test(line))
  return lines.slice(start + 1, next === -1 ? undefined : start + 1 + next).join('\n')
}

// ---------- 1. 结构（结算前验收） ----------

export interface AnnualMonthStructure {
  readonly count: number
  readonly mismatched: readonly {
    readonly index: number
    readonly expected: string
    readonly found: string | null
  }[]
  /** 正文过短（含空节）的小节 */
  readonly thin: readonly { readonly index: number; readonly chars: number }[]
}

/** 逐月章结构；`sectionTitle` 为 `definition.prompt.sections[ANNUAL_MONTHS_SECTION_INDEX]` */
export function annualMonthStructure(
  text: string,
  locale: string,
  sectionTitle: string,
  year: number = ANNUAL_REPORT_YEAR,
): AnnualMonthStructure {
  return monthSectionStructure(
    text,
    sectionTitle,
    yearMonths(year).map((m, i) => monthHeading(locale, m, i)),
  )
}

/** 西方站 `annual-west` 提示词中逐月章的序号（en、es 的 sections 顺序相同） */
export const ANNUAL_WEST_MONTHS_SECTION_INDEX = 3

/**
 * `annual-west` 逐月小节应有的标题：取自复算结果 `months[].heading`（个人月数因人而异，标题随数据生成，
 * 见 annual-west-data.ts 的 `westMonthHeading`）。结构不对时返回空数组，结构检查随之不通过。
 */
export function westMonthHeadings(result: Record<string, unknown>): string[] {
  const months = result.months
  if (!Array.isArray(months)) return []
  return months.map((m) => (typeof m?.heading === 'string' ? m.heading : ''))
}

/** 逐月章结构的通用核对：恰好按 `expected` 的标题与顺序分节，每节正文不过短 */
export function monthSectionStructure(
  text: string,
  sectionTitle: string,
  expected: readonly string[],
): AnnualMonthStructure {
  const parts = sectionBody(text, sectionTitle)
    .split(/^###[ \t]+/m)
    .slice(1)
  const sections = parts.map((part) => {
    const newline = part.indexOf('\n')
    const heading = (newline === -1 ? part : part.slice(0, newline)).trim()
    const body = newline === -1 ? '' : part.slice(newline + 1)
    return { heading, chars: body.replace(/\s/g, '').length }
  })
  return {
    count: sections.length,
    mismatched: expected.flatMap((want, index) =>
      sections[index]?.heading === want
        ? []
        : [{ index, expected: want, found: sections[index]?.heading ?? null }],
    ),
    thin: sections.flatMap((s, index) =>
      s.chars < MIN_MONTH_BODY_CHARS ? [{ index, chars: s.chars }] : [],
    ),
  }
}

export function annualMonthStructurePassed(s: AnnualMonthStructure): boolean {
  return s.count === 12 && s.mismatched.length === 0 && s.thin.length === 0
}

/** `annual-west` 的结算前验收：逐月章十二个小节、标题与复算数据逐字相同、每节有正文 */
export function westMonthStructure(
  text: string,
  sectionTitle: string,
  result: Record<string, unknown>,
): AnnualMonthStructure {
  return monthSectionStructure(text, sectionTitle, westMonthHeadings(result))
}

// ---------- 2. 正文配对（评测与日志） ----------

/** `annual-west` 正文里与复算数据不符的个人月、个人年数 */
export interface WestNumberIssue {
  readonly kind: 'personal-month' | 'personal-year'
  readonly text: string
  readonly found: number
  readonly expected: number
}

const WEST_TERMS: Readonly<
  Record<string, { month: string; year: string; names: readonly string[] }>
> = {
  en: { month: 'Personal Month', year: 'Personal Year', names: EN_MONTH_NAMES },
  es: { month: 'mes personal', year: 'año personal', names: ES_MONTH_NAMES },
}

/**
 * `annual-west` 正文（不含标题行）的个人数配对：「<月名> (Personal Month N)」「<mes> (mes personal N)」的 N 与该月数据一致；
 * 「Personal Year N」「año personal N」（含独立写法，「22/4」这类主数 / 根数并写除外）等于报告年的个人年数。
 * 只用于评测（personalNumbers 硬性检查）与生成后的 warn 日志，不改写、不拒绝：独立的「Personal Year 1」
 * 也可能是在讲九年周期的一般含义，按数据改写会把正确的讲解改错（紧跟年份的写法指向明确，由 guard.ts 改正）。
 */
export function westMonthPairs(
  text: string,
  locale: string,
  result: Record<string, unknown>,
): WestNumberIssue[] {
  const terms = WEST_TERMS[locale]
  if (!terms) return []
  const months = Array.isArray(result.months) ? result.months : []
  const year = (result.personalYear as { value?: unknown } | undefined)?.value
  const body = text
    .split('\n')
    .filter((line) => !/^#{1,3}[ \t]/.test(line))
    .join('\n')
  const issues: WestNumberIssue[] = []
  const pair = new RegExp(
    `\\b(${terms.names.join('|')})\\s*\\(\\s*${terms.month}\\s+(\\d{1,2})\\s*\\)`,
    'gi',
  )
  for (const match of body.matchAll(pair)) {
    const index = terms.names.findIndex((n) => n.toLowerCase() === (match[1] ?? '').toLowerCase())
    const expected = months[index]?.personalMonth?.value
    const found = Number(match[2])
    if (typeof expected === 'number' && found !== expected)
      issues.push({ kind: 'personal-month', text: match[0], found, expected })
  }
  if (typeof year === 'number')
    for (const match of body.matchAll(
      new RegExp(`\\b${terms.year}\\s+(\\d{1,2})\\b(?!\\s*\\/)`, 'gi'),
    )) {
      const found = Number(match[1])
      if (found !== year)
        issues.push({ kind: 'personal-year', text: match[0], found, expected: year })
    }
  return issues
}

const STEMS = '甲乙丙丁戊己庚辛壬癸'
const BRANCHES = '子丑寅卯辰巳午未申酉戌亥'
const STEMS_KO = '갑을병정무기경신임계'
const BRANCHES_KO = '자축인묘진사오미신유술해'
const STEMS_PINYIN = ['Jia', 'Yi', 'Bing', 'Ding', 'Wu', 'Ji', 'Geng', 'Xin', 'Ren', 'Gui']
const BRANCHES_PINYIN = [
  'Zi',
  'Chou',
  'Yin',
  'Mao',
  'Chen',
  'Si',
  'Wu',
  'Wei',
  'Shen',
  'You',
  'Xu',
  'Hai',
]
const HANZI_PAIR = `[${STEMS}][${BRANCHES}]`
const HANGUL_PAIR = `[${STEMS_KO}][${BRANCHES_KO}]`
const PINYIN_PAIR = `(?:${STEMS_PINYIN.join('|')}) (?:${BRANCHES_PINYIN.join('|')})`

type Script = 'cjk' | 'ko' | 'en'
const scriptOf = (locale: string): Script =>
  locale === 'ko' ? 'ko' : locale === 'en' ? 'en' : 'cjk'

/** 韩文或拼音的干支 → 汉字（核对旁注汉字用） */
function hanziOf(name: string, script: Script): string {
  if (script === 'cjk') return name
  if (script === 'ko')
    return `${STEMS[STEMS_KO.indexOf(name[0] ?? '')] ?? ''}${BRANCHES[BRANCHES_KO.indexOf(name[1] ?? '')] ?? ''}`
  const [stem = '', branch = ''] = name.split(' ')
  return `${STEMS[STEMS_PINYIN.indexOf(stem)] ?? ''}${BRANCHES[BRANCHES_PINYIN.indexOf(branch)] ?? ''}`
}

/** 公历月：前面不能是数字或「四位年份 + 年」；数字与「月」之间可有空格（「7 月」） */
const GREGORIAN: Record<Script, string> = {
  cjk: '(?<!\\d)(?<!\\d\\s*年\\s*)(?<next>次年|翌年)?\\s*(?<month>\\d{1,2})\\s*月(?:份)?',
  ko: '(?<!\\d)(?<!\\d\\s*년\\s*)(?<next>이듬해)?\\s*(?<month>\\d{1,2})\\s*월',
  en: `\\b(?<month>${EN_MONTH_NAMES.join('|')})\\b(?<next> of the following year| \\(following year\\))?`,
}
/** 流月干支，带旁注汉字时一并取出 */
const GANZHI: Record<Script, string> = {
  cjk: `(?<![${STEMS}${BRANCHES}])(?<name>${HANZI_PAIR})\\s*月(?![柱令])`,
  ko: `(?<![가-힣])(?<name>${HANGUL_PAIR})(?:\\s*[(（]\\s*(?<gloss>${HANZI_PAIR})\\s*[)）])?\\s*월(?!주)`,
  en: `(?:(?<gloss>${HANZI_PAIR})\\s+)?(?<name>${PINYIN_PAIR})(?:\\s+(?<gloss2>${HANZI_PAIR}))?`,
}
const COPULA: Record<Script, string> = {
  cjk: '\\s*(?:是|為|为|即|乃|屬於|属于|屬|属|就是|正值|正逢|對應|对应|は|が|の|[ \\t・·:：—–-])\\s*',
  ko: '\\s*(?:은|는|의|[ \\t·:—–-])\\s*',
  en: '\\s*(?:is(?: the)?|falls in(?: the)?|belongs to(?: the)?|corresponds to(?: the)?|[·:—–-])\\s*',
}
const INNER: Record<Script, string> = {
  cjk: '(?<inner>[^（）()，。,.；;、\\n]{0,12}?)',
  ko: '(?<inner>[^（）()，。,.；;\\n]{0,16}?)',
  en: '(?<inner>[^()\\n,.;]{0,30}?)',
}
const AFTER: Record<Script, string> = {
  cjk: '(?<after>[^（）()，。,.；;、\\n]{0,8})',
  ko: '(?<after>[^（）()，。,.；;\\n]{0,10})',
  en: '(?<after>[^()\\n,.;]{0,24})',
}
/** 交节前的语境：公历月上旬仍属上一个流月，可写上一个流月 */
const BEFORE_TERM: Record<Script, RegExp> = {
  cjk: /末|尾|底|前|上旬|まで|終わり|至.{0,4}才/,
  ko: /말|끝|전|까지|초순/,
  en: /\b(?:end|tail|close|late|until|before|early)\b/i,
}
/** 交节后的语境：只能是交节后的流月（「立秋後仍是丁未月」是错的） */
const AFTER_TERM: Record<Script, RegExp> = {
  cjk: /後|后|過後|过后|から|以降/,
  ko: /뒤|후|이후|넘어|부터/,
  en: /\b(?:after|from|once|past)\b/i,
}
/** 本命语境：出生月、月柱、原局（「本命生於5月（辛巳月）」不是流月） */
const NATAL_BEFORE: Record<Script, RegExp> = {
  cjk: /(?:生於|生于|生在|出生|本命|原局|命局|命盤|命盘|命式|月柱|生まれ)[^，。,.；;\n]{0,8}$/,
  ko: /(?:태어난|태어났|출생|원국|명식|본명|월주)[^，。,.；;\n]{0,10}$/,
  en: /\b(?:born|birth|natal)\b[^,.;\n]{0,24}$/i,
}
const NATAL_AFTER: Record<Script, RegExp> = {
  cjk: /^[^，。,.；;\n]{0,4}(?:生|出生|生まれ)/,
  ko: /^[^，。,.；;\n]{0,6}(?:생|출생|태어)/,
  en: /^[^,.;\n]{0,12}(?:-born|\bborn\b|\bbirth\b)/i,
}
/** 带四位年份的月份说的是别的年份 */
const DATED_BEFORE: Record<Script, RegExp> = {
  cjk: /\d{4}\s*年\s*\d{1,2}\s*月\s*[（(]?[^，。,.；;\n]{0,6}$/,
  ko: /\d{4}\s*년\s*\d{1,2}\s*월\s*[(（]?[^，。,.；;\n]{0,6}$/,
  en: /\b\d{4}\s*\(?[^,.;\n]{0,6}$/,
}

const nameOf = (g: MonthGanzhi, script: Script) =>
  script === 'ko' ? g.hangul : script === 'en' ? g.pinyin : g.hanzi

const monthNumber = (script: Script, text: string) =>
  script === 'en'
    ? EN_MONTH_NAMES.indexOf(text as (typeof EN_MONTH_NAMES)[number]) + 1
    : Number(text)

interface YearFrame {
  /** 公历月 → 该月交节后的流月（1 月为次年的丑月） */
  readonly starts: ReadonlyMap<number, MonthGanzhi>
  /** 报告年 1 月交节后的丑月、上一年 12 月的子月 */
  readonly january: MonthGanzhi
  readonly previousDecember: MonthGanzhi
  /** 报告前后的流月：上一年的子、丑月，本年十二个月，次年寅月 */
  readonly valid: readonly MonthGanzhi[]
}

function yearFrame(year: number): YearFrame {
  const toGanzhi = (m: { stem: string; branch: string }) => monthGanzhi(m.stem, m.branch)
  const previous = yearMonths(year - 1)
    .slice(-2)
    .map(toGanzhi)
  const current = yearMonths(year)
  const next = yearMonths(year + 1)
    .slice(0, 1)
    .map(toGanzhi)
  return {
    starts: new Map(current.map((m) => [m.gregorianMonth, toGanzhi(m)])),
    january: previous[1] as MonthGanzhi,
    previousDecember: previous[0] as MonthGanzhi,
    valid: [...previous, ...current.map(toGanzhi), ...next],
  }
}

export interface MonthPairIssue {
  /** `pair`：公历月配错流月；`gloss`：韩文或拼音与旁注汉字不一致；`unknown`：逐月章内不属于本年前后的干支月 */
  readonly kind: 'pair' | 'gloss' | 'unknown'
  /** 原文片段 */
  readonly text: string
  readonly found: string
  readonly expected: readonly string[]
}

/** 某公历月可以写的流月：交节后的流月；不带「次年」的 1 月两个丑月都可；只有交节前语境时另可写上一个流月 */
function allowedFor(frame: YearFrame, n: number, next: boolean, context: string, script: Script) {
  const at = frame.starts.get(n)
  const after = n === 1 && !next ? [at, frame.january] : [at]
  const beforeOnly = BEFORE_TERM[script].test(context) && !AFTER_TERM[script].test(context)
  const previous = !beforeOnly
    ? []
    : n === 1
      ? next
        ? [frame.starts.get(12)]
        : [frame.starts.get(12), frame.previousDecember]
      : n === 2
        ? [frame.january]
        : [frame.starts.get(n - 1)]
  return [...after, ...previous].filter((m): m is MonthGanzhi => Boolean(m))
}

const skipContext = (script: Script, line: string, index: number, length: number) => {
  const before = line.slice(Math.max(0, index - 30), index)
  return (
    NATAL_BEFORE[script].test(before) ||
    DATED_BEFORE[script].test(before) ||
    NATAL_AFTER[script].test(line.slice(index + length))
  )
}

/**
 * 正文中的月份问题（不含标题行）：公历月与流月干支配错（「7月（丁未月）」「丁未月（7月）」「7月是丁未月」
 * 「7 月 丁未月」「July (Ding Wei)」等写法）、韩文或拼音与旁注汉字不一致、逐月章内出现本年前后以外的干支月。
 * 本命语境与带四位年份的月份跳过。
 */
export function annualMonthPairs(
  text: string,
  locale: string,
  sectionTitle: string,
  year: number = ANNUAL_REPORT_YEAR,
): MonthPairIssue[] {
  const script = scriptOf(locale)
  const frame = yearFrame(year)
  const g = GREGORIAN[script]
  const x = GANZHI[script]
  const xMonth = script === 'en' ? `${x}\\s+month\\b` : x
  const pairForms = [
    new RegExp(`${g}\\s*[（(]\\s*${INNER[script]}${x}${AFTER[script]}`, 'gu'),
    new RegExp(`${xMonth}\\s*[（(]\\s*${INNER[script]}${g}`, 'gu'),
    new RegExp(`${g}${COPULA[script]}${xMonth}${AFTER[script]}`, 'gu'),
  ]
  const bodyLines = (s: string) => s.split('\n').filter((line) => !/^#{1,3}[ \t]/.test(line))
  const issues: MonthPairIssue[] = []
  for (const line of bodyLines(text)) {
    // 旁注汉字（每处干支只查一次）
    if (script !== 'cjk')
      for (const match of line.matchAll(new RegExp(x, 'gu'))) {
        const name = match.groups?.name ?? ''
        const gloss = match.groups?.gloss ?? match.groups?.gloss2
        const want = hanziOf(name, script)
        if (gloss && gloss !== want)
          issues.push({ kind: 'gloss', text: match[0], found: gloss, expected: [want] })
      }
    for (const pattern of pairForms)
      for (const match of line.matchAll(pattern)) {
        const groups = match.groups ?? {}
        if (skipContext(script, line, match.index ?? 0, match[0].length)) continue
        const n = monthNumber(script, groups.month ?? '')
        if (n < 1 || n > 12) continue
        const name = groups.name ?? ''
        const context = `${groups.inner ?? ''}${groups.after ?? ''}`
        const allowed = allowedFor(frame, n, Boolean(groups.next), context, script).map((m) =>
          nameOf(m, script),
        )
        if (!allowed.includes(name))
          issues.push({ kind: 'pair', text: match[0], found: name, expected: allowed })
      }
  }
  const valid = frame.valid.map((m) => nameOf(m, script))
  const seen = new Set<string>()
  for (const line of bodyLines(sectionBody(text, sectionTitle)))
    for (const match of line.matchAll(new RegExp(xMonth, 'gu'))) {
      const name = match.groups?.name ?? ''
      if (valid.includes(name) || seen.has(name)) continue
      if (skipContext(script, line, match.index ?? 0, match[0].length)) continue
      seen.add(name)
      issues.push({ kind: 'unknown', text: match[0], found: name, expected: valid })
    }
  return issues
}
