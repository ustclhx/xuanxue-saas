import { yearMonths } from '@xuanxue/bazi'
import {
  ANNUAL_REPORT_YEAR,
  EN_MONTH_NAMES,
  type MonthGanzhi,
  monthGanzhi,
  monthHeading,
} from './annual-report.ts'

/**
 * 年度详批的流月一致性检查（annual-report-2027 spec「月份一致」）。生成结算前的验收（generate.ts）
 * 与评测（evals/readings-annual）共用这一套，只报告、不改写：句子有歧义时自动改写容易改错
 * （「8月（丁未月末，至立秋才轉入戊申月）」本身是对的），不符合时整份报告不通过验收、全额释放预扣。
 *
 * - 逐月章：恰好十二个 `###` 小节，按序、标题以 `monthHeading` 的写法开头。
 * - 全文的公历月与流月配对：「7月（丁未月）」「丁未月（7月）」「7月是丁未月」「7月 丁未月」等紧挨着的写法，
 *   干支须是该公历月交节后的流月；带交节语境（「月末」「立秋前」「仍」等）时也接受上一个流月，
 *   因为公历月的上旬仍属上一个节令月。只认完整的月份词：「12月」不当作「2月」，「2026年7月」不算流月。
 * - 逐月章内写成「干支月」的词都须是本年前后的流月；本命月柱的写法（「生於辛巳月」「月柱辛巳」）与带四位年份的月份不算。
 */

/** 年度详批提示词中逐月章的序号（五种语言的 sections 顺序相同，catalog.test 核对） */
export const ANNUAL_MONTHS_SECTION_INDEX = 5

const STEMS = '甲乙丙丁戊己庚辛壬癸'
const BRANCHES = '子丑寅卯辰巳午未申酉戌亥'
const HANZI_PAIR = `[${STEMS}][${BRANCHES}]`
const HANGUL_PAIR = '[갑을병정무기경신임계][자축인묘진사오미신유술해]'
const PINYIN_PAIR =
  '(?:Jia|Yi|Bing|Ding|Wu|Ji|Geng|Xin|Ren|Gui) (?:Zi|Chou|Yin|Mao|Chen|Si|Wu|Wei|Shen|You|Xu|Hai)'
const EN_MONTH = `\\b(${EN_MONTH_NAMES.join('|')})\\b`

/** 公历月：前面不能是数字（「12月」不是「2月」）或「年份 + 年」（「2026年7月」是具体日期，不是流月） */
const GREGORIAN: Record<'cjk' | 'ko' | 'en', string> = {
  cjk: `(?<!\\d)(?<!\\d\\s*年\\s*)(?:次年|翌年)?\\s*(\\d{1,2})月(?:份)?`,
  ko: `(?<!\\d)(?<!\\d\\s*년\\s*)(?:이듬해\\s*)?(\\d{1,2})월`,
  en: `${EN_MONTH}(?: of the following year| \\(following year\\))?`,
}
/** 流月干支：完整的「干支月」词，不含「月柱」「月令」，前面不能紧接另一个干支字 */
const GANZHI: Record<'cjk' | 'ko' | 'en', string> = {
  cjk: `(?<![${STEMS}${BRANCHES}])(${HANZI_PAIR})月(?![柱令])`,
  ko: `(?<![가-힣])(${HANGUL_PAIR})(?:\\s*[(（]\\s*${HANZI_PAIR}\\s*[)）])?\\s*월(?!주)`,
  en: `(?:${HANZI_PAIR}\\s+)?(${PINYIN_PAIR})(?:\\s+month\\b)?`,
}
/** 公历月与干支之间的连接：系词或紧挨着的空格、间隔号 */
const COPULA: Record<'cjk' | 'ko' | 'en', string> = {
  cjk: '\\s*(?:是|為|为|即|乃|屬於|属于|屬|属|就是|正值|正逢|對應|对应|は|が|の|[ \\t・·:：—–-])\\s*',
  ko: '\\s*(?:은|는|의|[ \\t·:—–-])\\s*',
  en: '\\s*(?:is(?: the)?|falls in(?: the)?|belongs to(?: the)?|corresponds to(?: the)?|[·:—–-])\\s*',
}
/** 括号内、干支前后可以有的短语（不跨标点） */
const INNER: Record<'cjk' | 'ko' | 'en', string> = {
  cjk: '[^（）()，。,.；;、\\n]{0,12}?',
  ko: '[^（）()，。,.；;\\n]{0,16}?',
  en: '[^()\\n,.;]{0,30}?',
}
const AFTER: Record<'cjk' | 'ko' | 'en', string> = {
  cjk: '[^（）()，。,.；;、\\n]{0,8}',
  ko: '[^（）()，。,.；;\\n]{0,10}',
  en: '[^()\\n,.;]{0,24}',
}
/** 交节语境：公历月上旬仍属上一个流月 */
const TRANSITION: Record<'cjk' | 'ko' | 'en', RegExp> = {
  cjk: /末|尾|底|前|仍|還|还|尚|交|轉|转|入|起|後|后|まで|まだ|終わり|から|立[春夏秋冬]|[驚惊]蟄|清明|芒種|芒种|小暑|白露|寒露|大雪|小寒|節|节/,
  ko: /말|끝|전|까지|아직|여전히|넘어|바뀌|절입|입[춘하추동]|경칩|청명|망종|소서|백로|한로|대설|소한/,
  en: /\b(?:end|tail|close|late|until|still|before|after|early|start|turn|shift|switch|enter|begin)/i,
}
/** 本命语境：出生月、月柱、原局 */
const NATAL_BEFORE: Record<'cjk' | 'ko' | 'en', RegExp> = {
  cjk: /(?:生於|生于|生在|出生|本命|原局|命局|命盤|命盘|命式|月柱|生まれ)[^，。,.；;\n]{0,6}$/,
  ko: /(?:태어난|출생|원국|명식|본명|월주)[^，。,.；;\n]{0,8}$/,
  en: /\b(?:born|birth|natal)\b[^,.;\n]{0,20}$/i,
}
/** 带四位年份的公历月（「2026年7月（乙未月）」）说的是别的年份，不当作本年流月 */
const DATED_BEFORE: Record<'cjk' | 'ko' | 'en', RegExp> = {
  cjk: /\d{4}\s*年\s*\d{1,2}\s*月\s*[（(]?[^，。,.；;\n]{0,6}$/,
  ko: /\d{4}\s*년\s*\d{1,2}\s*월\s*[(（]?[^，。,.；;\n]{0,6}$/,
  en: /\b\d{4}\s*\(?[^,.;\n]{0,6}$/,
}
const NATAL_AFTER: Record<'cjk' | 'ko' | 'en', RegExp> = {
  cjk: /^\s*(?:生|出生|生まれ)/,
  ko: /^\s*(?:생|출생|에 태어)/,
  en: /^\s*(?:-born|birth)/i,
}

type Script = 'cjk' | 'ko' | 'en'
const scriptOf = (locale: string): Script =>
  locale === 'ko' ? 'ko' : locale === 'en' ? 'en' : 'cjk'

const nameOf = (g: MonthGanzhi, script: Script) =>
  script === 'ko' ? g.hangul : script === 'en' ? g.pinyin : g.hanzi

const monthNumber = (script: Script, text: string) =>
  script === 'en'
    ? EN_MONTH_NAMES.indexOf(text as (typeof EN_MONTH_NAMES)[number]) + 1
    : Number(text)

interface YearFrame {
  /** 公历月 → 该月交节后的流月（1 月有报告年与次年两个丑月） */
  readonly starts: ReadonlyMap<number, readonly MonthGanzhi[]>
  /** 报告前后的流月：上一年的子、丑月，本年十二个月，次年寅月 */
  readonly valid: readonly MonthGanzhi[]
}

function yearFrame(year: number): YearFrame {
  const toGanzhi = (m: { stem: string; branch: string }) => monthGanzhi(m.stem, m.branch)
  const previous = yearMonths(year - 1).slice(-2)
  const current = yearMonths(year)
  const next = yearMonths(year + 1).slice(0, 1)
  const starts = new Map<number, MonthGanzhi[]>()
  for (const m of [...previous.slice(-1), ...current]) {
    const list = starts.get(m.gregorianMonth) ?? []
    list.push(toGanzhi(m))
    starts.set(m.gregorianMonth, list)
  }
  return { starts, valid: [...previous, ...current, ...next].map(toGanzhi) }
}

export interface MonthPairIssue {
  /** 原文片段 */
  readonly text: string
  readonly month: number
  readonly found: string
  readonly expected: readonly string[]
}

export interface AnnualMonthIssues {
  readonly headings: {
    readonly count: number
    readonly mismatched: readonly {
      readonly index: number
      readonly expected: string
      readonly found: string | null
    }[]
  }
  readonly pairs: readonly MonthPairIssue[]
  /** 逐月章内不属于本年前后的「干支月」 */
  readonly unknown: readonly string[]
}

function sectionBody(markdown: string, title: string): string {
  const lines = markdown.split('\n')
  const start = lines.findIndex((line) => /^##[ \t]/.test(line) && line.includes(title))
  if (start === -1) return ''
  const next = lines.slice(start + 1).findIndex((line) => /^##[ \t]/.test(line))
  return lines.slice(start + 1, next === -1 ? undefined : start + 1 + next).join('\n')
}

function pairIssues(text: string, script: Script, frame: YearFrame): MonthPairIssue[] {
  const g = GREGORIAN[script]
  const x = GANZHI[script]
  const forms: { pattern: RegExp; order: 'gx' | 'xg' }[] = [
    // 7月（丁未月）、8月（丁未月末，……）、July (late Bing Wu month)
    {
      pattern: new RegExp(`${g}\\s*[（(]\\s*(${INNER[script]})${x}(${AFTER[script]})`, 'gu'),
      order: 'gx',
    },
    // 丁未月（7月）、Ding Wei month (July)
    {
      pattern: new RegExp(`${x}\\s*[（(]\\s*(${INNER[script]})${g}()`, 'gu'),
      order: 'xg',
    },
    // 7月是丁未月、7월은 정미월、July is the Ding Wei month、标题式「7月 丁未月」
    {
      pattern: new RegExp(
        `${g}${COPULA[script]}()${script === 'en' ? `(?:${HANZI_PAIR}\\s+)?(${PINYIN_PAIR})\\s+month\\b` : x}(${AFTER[script]})`,
        'gu',
      ),
      order: 'gx',
    },
  ]
  const issues: MonthPairIssue[] = []
  for (const line of text.split('\n')) {
    if (/^#{1,3}[ \t]/.test(line)) continue
    for (const { pattern, order } of forms) {
      for (const match of line.matchAll(pattern)) {
        const [all, a = '', inner = '', b = '', after = ''] = match
        const [month, found] = order === 'gx' ? [a, b] : [b, a]
        const n = monthNumber(script, month)
        const starts = frame.starts.get(n)
        if (!starts) continue
        const context = `${inner}${after}`
        const previous = frame.starts.get(n === 1 ? 12 : n - 1) ?? []
        const allowed = TRANSITION[script].test(context) ? [...starts, ...previous] : starts
        const names = allowed.map((m) => nameOf(m, script))
        if (!names.includes(found)) issues.push({ text: all, month: n, found, expected: names })
      }
    }
  }
  return issues
}

function unknownMonthNames(body: string, script: Script, frame: YearFrame): string[] {
  const valid = frame.valid.map((m) => nameOf(m, script))
  const pattern =
    script === 'en'
      ? new RegExp(`(?:${HANZI_PAIR}\\s+)?(${PINYIN_PAIR}) month\\b`, 'g')
      : new RegExp(GANZHI[script], 'gu')
  const unknown = new Set<string>()
  for (const match of body.matchAll(pattern)) {
    const name = match[1] as string
    if (valid.includes(name)) continue
    const index = match.index ?? 0
    const before = body.slice(Math.max(0, index - 30), index)
    if (NATAL_BEFORE[script].test(before) || DATED_BEFORE[script].test(before)) continue
    if (NATAL_AFTER[script].test(body.slice(index + match[0].length))) continue
    unknown.add(name)
  }
  return [...unknown]
}

/**
 * 核对交付正文（已转成报告语言的字形）。`sectionTitle` 为逐月章标题
 * （`definition.prompt.sections[ANNUAL_MONTHS_SECTION_INDEX]`）。
 */
export function annualMonthIssues(
  text: string,
  locale: string,
  sectionTitle: string,
  year: number = ANNUAL_REPORT_YEAR,
): AnnualMonthIssues {
  const script = scriptOf(locale)
  const frame = yearFrame(year)
  const body = sectionBody(text, sectionTitle)
  const expected = yearMonths(year).map((m, i) => monthHeading(locale, m, i))
  const headings = [...body.matchAll(/^###[ \t]*(.+?)[ \t]*$/gm)].map((m) => m[1] as string)
  const mismatched = expected.flatMap((want, index) =>
    headings[index]?.startsWith(want)
      ? []
      : [{ index, expected: want, found: headings[index] ?? null }],
  )
  return {
    headings: { count: headings.length, mismatched },
    pairs: pairIssues(text, script, frame),
    unknown: unknownMonthNames(body, script, frame),
  }
}

export function annualMonthsPassed(issues: AnnualMonthIssues): boolean {
  return (
    issues.headings.count === 12 &&
    issues.headings.mismatched.length === 0 &&
    issues.pairs.length === 0 &&
    issues.unknown.length === 0
  )
}
