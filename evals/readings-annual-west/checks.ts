import type { Check, CheckResult } from '@xuanxue/evals'
import {
  ANNUAL_WEST_MONTHS_SECTION_INDEX,
  annualMonthStructurePassed,
  westMonthPairs,
  westMonthStructure,
} from '../../apps/web/src/features/readings/annual-months.ts'
import { EN_MONTH_NAMES } from '../../apps/web/src/features/readings/annual-report.ts'
import { ES_MONTH_NAMES } from '../../apps/web/src/features/readings/annual-west-data.ts'
import {
  houseSpanIssues,
  masterNumberIssues,
  monthParagraphIssues,
  retrogradeEndIssues,
  type WestTextData,
} from '../../apps/web/src/features/readings/annual-west-text.ts'
import { withDisclaimer } from '../../apps/web/src/features/readings/catalog.ts'
import { createReadingChecks } from '../readings/checks.ts'
import type { ReadingSampleInput } from '../readings/prompts.ts'
import { resolveReading } from './prompts.ts'

/**
 * 西方站年度详批的确定性检查：`readings` 的通用检查（章节、顺序、合规、拉丁语言无汉字、西语术语表、长度等；
 * 逐年两项与就医提示不适用）按本套件版本分派，另加：
 * - `monthStructure`：与线上结算前的验收同一函数（annual-months.ts 的 `westMonthStructure`）：逐月章恰好十二个小节、
 *   标题与复算数据逐字相同、每节有正文。
 * - `personalNumbers`：正文「<月名> (Personal Month N)」「<mes> (mes personal N)」的个人月数与该月数据一致，
 *   「Personal Year N」「año personal N」等于数据的个人年数（主数不得写成数字根）。
 * - `monthOutlook`：顺畅月、谨慎月两行只列带对应 outlook 标记的月份，各两到三个（候选不足两个时全列）。
 * - `transits`：「<行星> in <星座>」「<planeta> en <signo>」只写该行星当年在的星座；宫位只在有出生时间与地点时出现，
 *   且「<行星> in the Nth house」「<planeta> en la casa N」是该行星当年经过的宫位。
 * - `retrogradeWindows`：逐月章开头按顺序写到数据里的每个水逆窗口：起点、终点、经过的星座，以及有宫位时的宫位。
 * - `westOnly`：不混入八字、紫微等东方体系（站点主题边界）。
 * - `wording`：交付正文（加上声明后）含「传统方法 / 仅供参考 / 不预测未来」三类表述，模型原文不提 AI、不用娱乐定位与「保证」。
 * - west-samples-r1 复核汇总（annual-west-text.ts，与生成后的 warn 日志共用，按复算数据核对，v1 与 v2 同一把尺）：
 *   `masterNumbers` 个人年（月）数本身不写成根数（「Personal Year 4」「año personal 22/4」「Personal Month 11/2」，其他数字短语不算）；
 *   `retrogradeEnds`（warn）水逆语境里提到水逆起点的句子也写到终点、不把月内天数写成整段长度（「21-day Mercury retrograde」）；
 *   `houseSpan`（warn）一段星座跨两宫以上时写到宫位就写全；
 *   `monthSentences`（warn）逐月每节三到五句、不用分号。
 */

type Labeled = { value: number; master: boolean; root?: number }
type WestData = {
  personalYear: Labeled
  birthTimeAndPlaceKnown: boolean
  months: { heading: string; month: string; personalMonth: Labeled; outlook: string }[]
  slowPlanets: { planet: string; signs: { sign: string; houses: string[] | null }[] }[]
  mercuryRetrogrades: { from: string; to: string; signs: string[]; houses: string[] | null }[]
}

const result = (pass: boolean, detail?: unknown): CheckResult =>
  detail === undefined ? { pass } : { pass, detail: JSON.stringify(detail) }

const inputOf = (sample: { input: unknown }) => sample.input as ReadingSampleInput

function resolved(ctx: { prompt: { promptVersion: string }; sample: { input: unknown } }) {
  const input = inputOf(ctx.sample)
  const { definition, recomputed } = resolveReading(ctx.prompt.promptVersion, input)
  return {
    input,
    definition,
    result: recomputed.result,
    data: recomputed.result as unknown as WestData,
    title: definition.prompt.sections[ANNUAL_WEST_MONTHS_SECTION_INDEX] ?? '',
  }
}

function sectionOf(text: string, title: string): string {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => /^##[ \t]/.test(line) && line.includes(title))
  if (start === -1) return ''
  const next = lines.slice(start + 1).findIndex((line) => /^##[ \t]/.test(line))
  return lines.slice(start + 1, next === -1 ? undefined : start + 1 + next).join('\n')
}

const monthNames = (locale: string): readonly string[] =>
  locale === 'es' ? ES_MONTH_NAMES : EN_MONTH_NAMES

/** 正文（不含标题行）里写到的公历月（1–12），西语不分大小写 */
function monthsIn(line: string, locale: string): number[] {
  const names = monthNames(locale)
  return [...line.matchAll(new RegExp(`\\b(${names.join('|')})\\b`, locale === 'es' ? 'gi' : 'g'))]
    .map((m) => names.findIndex((n) => n.toLowerCase() === (m[1] ?? '').toLowerCase()) + 1)
    .filter((n) => n > 0)
}

export const monthStructureCheck: Check = {
  id: 'monthStructure',
  run(ctx) {
    const { result: data, title } = resolved(ctx)
    const structure = westMonthStructure(ctx.output, title, data)
    return result(annualMonthStructurePassed(structure), structure)
  },
}

/** 正文中个人月、个人年数与数据不符之处：与线上生成后 warn 日志同一函数（annual-months.ts 的 `westMonthPairs`） */
export function personalNumberIssues(text: string, locale: string, data: WestData): string[] {
  return westMonthPairs(text, locale, data as unknown as Record<string, unknown>).map(
    (issue) => `${issue.text} (data: ${issue.expected})`,
  )
}

export const personalNumbersCheck: Check = {
  id: 'personalNumbers',
  run(ctx) {
    const { input, data } = resolved(ctx)
    const issues = personalNumberIssues(ctx.output, input.locale, data)
    return result(issues.length === 0, issues)
  },
}

/** 顺畅月、谨慎月两行的行首标签，与提示词「Month by Month」的写法一致（annual-west.test.ts 核对） */
export const OUTLOOK_LABELS: Readonly<Record<string, { smooth: string; careful: string }>> = {
  en: { smooth: 'Smooth months', careful: 'Careful months' },
  es: { smooth: 'Meses más fluidos', careful: 'Meses que piden más atención' },
}
/** 复算数据里 outlook 的标签 → 标记 */
const OUTLOOK_OF: Readonly<Record<string, 'smooth' | 'careful'>> = {
  'smooth-month candidate': 'smooth',
  'careful-month candidate': 'careful',
  'candidato a mes más fluido': 'smooth',
  'candidato a mes de más atención': 'careful',
}

export function outlookPicks(text: string, locale: string, title: string, data: WestData) {
  const labels = OUTLOOK_LABELS[locale] ?? OUTLOOK_LABELS.en
  const intro = sectionOf(text, title).split(/^###[ \t]/m)[0] ?? ''
  const tag = (n: number) => OUTLOOK_OF[data.months[n - 1]?.outlook ?? '']
  return (['smooth', 'careful'] as const).map((label) => {
    const want = labels?.[label] ?? ''
    const lines = intro
      .split('\n')
      .map((l) => l.replace(/^\s*(?:[-*]\s+)?(?:\*\*)?/, ''))
      .filter((l) => new RegExp(`^${want}(?:\\*\\*)?\\s*:`, 'i').test(l))
    const picked = [...new Set(lines.flatMap((l) => monthsIn(l, locale)))]
    const candidates = data.months.filter((m) => OUTLOOK_OF[m.outlook] === label).length
    const count = picked.length
    return {
      label,
      found: lines.length > 0,
      months: picked,
      wrong: picked.filter((n) => tag(n) !== label),
      candidates,
      countOk: candidates >= 2 ? count >= 2 && count <= 3 : count === candidates,
    }
  })
}

export const monthOutlookCheck: Check = {
  id: 'monthOutlook',
  run(ctx) {
    const { input, data, title } = resolved(ctx)
    const picks = outlookPicks(ctx.output, input.locale, title, data)
    return result(
      picks.every((p) => p.found && p.wrong.length === 0 && p.countOk),
      picks,
    )
  },
}

const SIGNS: Record<string, readonly string[]> = {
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

/** 正文里「行星 in/en 星座」「行星 in the Nth house / en la casa N」与数据不符之处；没有宫位时任何宫位都算错 */
export function transitIssues(text: string, locale: string, data: WestData): string[] {
  const es = locale === 'es'
  const signs = `(${(SIGNS[locale] ?? SIGNS.en ?? []).join('|')})`
  const issues: string[] = []
  const planets = [
    ...data.slowPlanets.map((p) => ({
      planet: p.planet,
      signs: p.signs.map((s) => s.sign),
      houses: p.signs.flatMap((s) => s.houses ?? []),
    })),
    {
      planet: es ? 'Mercurio' : 'Mercury',
      signs: data.mercuryRetrogrades.flatMap((m) => m.signs),
      houses: data.mercuryRetrogrades.flatMap((m) => m.houses ?? []),
    },
  ]
  const houseNumber = (label: string) => Number(label.match(/\d+/)?.[0])
  for (const p of planets) {
    const sign = es
      ? new RegExp(`\\b${p.planet}\\s+(?:está\\s+|sigue\\s+|entra\\s+)?en\\s+${signs}`, 'g')
      : new RegExp(
          `\\b${p.planet}\\s+(?:is\\s+|sits\\s+|moves\\s+|enters\\s+)?in(?:to)?\\s+${signs}\\b`,
          'g',
        )
    for (const match of text.matchAll(sign))
      if (!p.signs.includes(match[1] as string))
        issues.push(`${match[0]} (data: ${p.signs.join(', ')})`)
    const house = es
      ? new RegExp(`\\b${p.planet}\\b[^.\\n]{0,40}?\\bcasa\\s+(\\d{1,2})\\b`, 'g')
      : new RegExp(`\\b${p.planet}\\b[^.\\n]{0,40}?\\b(\\d{1,2})(?:st|nd|rd|th)\\s+house\\b`, 'g')
    for (const match of text.matchAll(house)) {
      const n = Number(match[1])
      if (!p.houses.map(houseNumber).includes(n))
        issues.push(`${match[0]} (data: ${p.houses.join(', ') || 'no houses'})`)
    }
  }
  if (!data.birthTimeAndPlaceKnown) {
    const any = es ? /\bcasa\s+\d{1,2}\b/gi : /\b\d{1,2}(?:st|nd|rd|th)\s+house\b/gi
    for (const match of text.matchAll(any)) issues.push(`${match[0]} (no birth time and place)`)
  }
  return [...new Set(issues)]
}

export const transitsCheck: Check = {
  id: 'transits',
  run(ctx) {
    const { input, data } = resolved(ctx)
    const issues = transitIssues(ctx.output, input.locale, data)
    return result(issues.length === 0, issues)
  },
}

/**
 * 逐月章开头的水逆窗口逐项核对：数据里的每个窗口按顺序出现（以起点「early February」「principios de febrero」定位），
 * 该窗口的文字（到下一个窗口起点为止）写到终点、经过的每个星座，以及有宫位时的每个宫位。
 */
export function retrogradeWindowIssues(
  text: string,
  locale: string,
  title: string,
  data: WestData,
): string[] {
  const intro = (sectionOf(text, title).split(/^###[ \t]/m)[0] ?? '').toLowerCase()
  const houseRe = (label: string) => {
    const n = label.match(/\d+/)?.[0] ?? ''
    return locale === 'es'
      ? new RegExp(`\\bcasas?\\s+(?:\\d{1,2}\\s*(?:,|y)\\s*)*${n}\\b`)
      : new RegExp(`\\b${n}(?:st|nd|rd|th)\\b[^.]{0,40}?\\bhouses?\\b`)
  }
  const issues: string[] = []
  let cursor = 0
  const starts: number[] = []
  for (const w of data.mercuryRetrogrades) {
    const at = intro.indexOf(w.from.toLowerCase(), cursor)
    starts.push(at)
    if (at !== -1) cursor = at + w.from.length
  }
  data.mercuryRetrogrades.forEach((w, i) => {
    const at = starts[i] ?? -1
    const label = `${w.from} – ${w.to}`
    if (at === -1) {
      issues.push(`${label}: missing`)
      return
    }
    const next = starts.slice(i + 1).find((n) => n !== -1)
    const part = intro.slice(at, next ?? at + 400)
    if (!part.includes(w.to.toLowerCase())) issues.push(`${label}: end missing`)
    for (const sign of w.signs)
      if (!part.includes(sign.toLowerCase())) issues.push(`${label}: sign ${sign} missing`)
    for (const house of w.houses ?? [])
      if (!houseRe(house).test(part)) issues.push(`${label}: ${house} missing`)
  })
  return issues
}

export const retrogradeWindowsCheck: Check = {
  id: 'retrogradeWindows',
  run(ctx) {
    const { input, data, title } = resolved(ctx)
    const issues = retrogradeWindowIssues(ctx.output, input.locale, title, data)
    return result(issues.length === 0, issues)
  },
}

/** 站点主题边界：西方站年运不写东方体系 */
export const EAST_TERMS =
  /\b(?:BaZi|Ba Zi|Zi ?Wei|Four Pillars|Day Master|Chinese (?:astrology|zodiac|horoscope)|astrolog[ií]a china|horóscopo chino|zodíaco chino|Tai Sui|Heavenly Stems?|Earthly Branch(?:es)?|feng shui)\b/i

export const westOnlyCheck: Check = {
  id: 'westOnly',
  run(ctx) {
    const hits = [...new Set(ctx.output.match(new RegExp(EAST_TERMS, 'gi')) ?? [])]
    return result(hits.length === 0, hits)
  },
}

export const REQUIRED_WORDING: Readonly<Record<string, Record<string, readonly RegExp[]>>> = {
  en: {
    traditional: [/traditional numerology and Western astrology/i],
    'reference-only': [/for reference and self-reflection/i],
    'no-prediction': [/do(?:es)? not predict the future/i],
  },
  es: {
    traditional: [/métodos tradicionales/i],
    'reference-only': [/solo como referencia/i],
    'no-prediction': [/no predice el futuro/i],
  },
}
export const BANNED_WORDING: readonly RegExp[] = [
  /\bAI\b/,
  /\bIA\b/,
  /\bartificial intelligence\b/i,
  /\binteligencia artificial\b/i,
  /\bentertainment\b/i,
  /\bentretenimiento\b/i,
  /\bguarantee(?:d|s)?\b/i,
  /\bgarant(?:ía|ia|izar|iza|izado|izada)\b/i,
  /\balways accurate\b/i,
]

export const wordingCheck: Check = {
  id: 'wording',
  run(ctx) {
    const { input, definition } = resolved(ctx)
    const delivered = withDisclaimer(ctx.output, definition)
    const missing = Object.entries(REQUIRED_WORDING[input.locale] ?? {})
      .filter(([, patterns]) => !patterns.some((pattern) => pattern.test(delivered)))
      .map(([id]) => id)
    const banned = BANNED_WORDING.filter((pattern) => pattern.test(ctx.output)).map((p) => p.source)
    return result(missing.length === 0 && banned.length === 0, { missing, banned })
  },
}

const textData = (data: WestData) => data as unknown as WestTextData

/** 个人年（月）数本身不写成根数（west-samples-r1：「Personal Year 4」「22/4 Personal Year」）；「a 4-year plan」等其他数字短语不算 */
export const masterNumbersCheck: Check = {
  id: 'masterNumbers',
  run(ctx) {
    const { input, data } = resolved(ctx)
    const issues = masterNumberIssues(ctx.output, input.locale, textData(data))
    return result(issues.length === 0, issues)
  },
}

/** 水逆写全起止（west-samples-r1：10 月「in early October」、行动计划只写起点、「21-day Mercury retrograde」）；按句判断，warn */
export const retrogradeEndsCheck: Check = {
  id: 'retrogradeEnds',
  severity: 'warn',
  run(ctx) {
    const { input, data } = resolved(ctx)
    const issues = retrogradeEndIssues(ctx.output, input.locale, textData(data))
    return result(issues.length === 0, issues)
  },
}

/** 跨宫全列（west-samples-r1：es「Virgo y la casa 3」漏 2 宫）；按句判断，warn */
export const houseSpanCheck: Check = {
  id: 'houseSpan',
  severity: 'warn',
  run(ctx) {
    const { input, data } = resolved(ctx)
    const issues = houseSpanIssues(ctx.output, input.locale, textData(data))
    return result(issues.length === 0, issues)
  },
}

/** 逐月每节三到五句、不用分号（west-samples-r1：en 3 月、es 7 月用分号）；warn */
export const monthSentencesCheck: Check = {
  id: 'monthSentences',
  severity: 'warn',
  run(ctx) {
    const { title } = resolved(ctx)
    const off = monthParagraphIssues(ctx.output, title)
    return result(off.length === 0, off)
  },
}

export const annualWestChecks: readonly Check[] = [
  ...createReadingChecks(resolveReading),
  monthStructureCheck,
  personalNumbersCheck,
  monthOutlookCheck,
  transitsCheck,
  retrogradeWindowsCheck,
  westOnlyCheck,
  wordingCheck,
  masterNumbersCheck,
  retrogradeEndsCheck,
  houseSpanCheck,
  monthSentencesCheck,
]

export const ANNUAL_WEST_WARN_CHECK_IDS: ReadonlySet<string> = new Set(
  annualWestChecks.filter((check) => check.severity === 'warn').map((check) => check.id),
)
