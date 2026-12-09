import type { Check, CheckResult } from '@xuanxue/evals'
import {
  ANNUAL_MONTHS_SECTION_INDEX,
  annualMonthPairs,
  annualMonthStructure,
  annualMonthStructurePassed,
} from '../../apps/web/src/features/readings/annual-months.ts'
import { EN_MONTH_NAMES } from '../../apps/web/src/features/readings/annual-report.ts'
import {
  type AnnualTextData,
  candidateWordIssues,
  elementBalanceIssues,
  mainHiddenStemIssues,
  monthBranchTenGodIssues,
} from '../../apps/web/src/features/readings/annual-text.ts'
import { withDisclaimer } from '../../apps/web/src/features/readings/catalog.ts'
import { chineseTraditionalGlyphs } from '../../apps/web/src/features/readings/ja-glyphs.ts'
import { ANNUAL_EAST_V1_KO } from '../../apps/web/src/features/readings/prompts/annual-east.ko.v1.ts'
import { createReadingChecks } from '../readings/checks.ts'
import type { ReadingSampleInput } from '../readings/prompts.ts'
import {
  scriptCheck as enScriptCheck,
  hanRunsCheck,
  wordingIssues,
} from '../readings-east-en/checks.ts'
import { glossaryCheck, kanaCheck, simplifiedGlyphsCheck } from '../readings-ja/checks.ts'
import { resolveReading } from './prompts.ts'

/**
 * 年度详批的确定性检查：`readings` 的全部检查（章节、顺序、合规、字形、就医提示、长度等；
 * 年度详批没有「流年逐年」章，逐年两项记为 not applicable）按本套件版本分派，另加：
 * - `monthStructure`：与线上结算前的验收同一函数（annual-months.ts）：逐月章恰好十二个小节、标题与数据逐字相同、每节有正文。
 * - `monthConsistency`（spec「月份一致」）：正文的公历月与流月干支配对、旁注汉字、本年以外的干支月；只在评测里拦，线上只记 warn。
 * - `monthOutlook`：顺畅月、谨慎月两行只列带对应 outlook 标记的月份，各两到三个（候选不足两个时全列）。
 * - `monthSentences`（warn）：逐月每节三到五句。
 * - r2 示例复核汇总（annual-text.ts，与生成后的 warn 日志共用，按复算数据核对，v1 与 v2 同一把尺）：
 *   `monthBranchTenGod`（warn）逐月小节写出地支本气十神；`candidateWord` 正文不写提示词的「候选 / candidate」标记；
 *   en `mainHiddenStem`「main hidden stem」后的干须是所说地支的本气、不把多个干都叫 main；zh `elementBalance`（warn）偏旺 / 偏少的五行须高于 / 低于平均占比。
 * - 语言专属：ja 沿用 readings-ja 的假名比例、简体字形与术语表，另提示中文繁体 / 旧字形（`traditionalGlyphs`，warn）；
 *   逐月小节只在天中殺流月里提天中殺（`tenchusatsuMonths`）；ko 拦括注里不在提示词对照表与用语表中的汉字（含简体，`hanjaGloss`）；en 沿用 readings-east-en 的文字比例与声明表述。
 */

const result = (pass: boolean, detail?: unknown): CheckResult =>
  detail === undefined ? { pass } : { pass, detail: JSON.stringify(detail) }

const inputOf = (sample: { input: unknown }) => sample.input as ReadingSampleInput

/** 逐月章结构：与线上结算前的验收同一函数（不通过的报告线上不会交付） */
export const monthStructureCheck: Check = {
  id: 'monthStructure',
  run(ctx) {
    const input = inputOf(ctx.sample)
    const { definition } = resolveReading(ctx.prompt.promptVersion, input)
    const title = definition.prompt.sections[ANNUAL_MONTHS_SECTION_INDEX] ?? ''
    const structure = annualMonthStructure(ctx.output, input.locale, title)
    return result(annualMonthStructurePassed(structure), structure)
  },
}

/**
 * 正文月份与干支配对（只在评测里拦，线上只记 warn）：配错的公历月与流月、旁注汉字不一致、逐月章内本年以外的干支月。
 * 规则判不完自由文本的语境，误报时由复核者看原文判断（已知情形见 annual-months.test.ts）。
 */
export const monthConsistencyCheck: Check = {
  id: 'monthConsistency',
  run(ctx) {
    const input = inputOf(ctx.sample)
    const { definition } = resolveReading(ctx.prompt.promptVersion, input)
    const title = definition.prompt.sections[ANNUAL_MONTHS_SECTION_INDEX] ?? ''
    const issues = annualMonthPairs(ctx.output, input.locale, title)
    return result(issues.length === 0, issues)
  },
}

type Outlook = 'smooth' | 'careful' | 'neutral'
type OutlookMonth = { index: number; gregorianMonth: number; outlook: Outlook }

/** 顺畅月、谨慎月两行的行首标签，与五种语言提示词「十二个月逐月」的写法一致（annual.test.ts 核对） */
export const OUTLOOK_LABELS: Readonly<Record<string, { smooth: string; careful: string }>> = {
  'zh-Hant': { smooth: '順暢月', careful: '謹慎月' },
  'zh-Hans': { smooth: '顺畅月', careful: '谨慎月' },
  ja: { smooth: '追い風の月', careful: '慎重に進めたい月' },
  ko: { smooth: '순조로운 달', careful: '신중할 달' },
  en: { smooth: 'Smooth months', careful: 'Careful months' },
}

function monthsSection(text: string, title: string): string {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => /^##[ \t]/.test(line) && line.includes(title))
  if (start === -1) return ''
  const next = lines.slice(start + 1).findIndex((line) => /^##[ \t]/.test(line))
  return lines.slice(start + 1, next === -1 ? undefined : start + 1 + next).join('\n')
}

/** 一行里写到的公历月（1–12）；「次年 / 翌年 / 이듬해 / of the following year」的 1 月同样记为 1 */
function gregorianMonthsIn(line: string, locale: string): number[] {
  if (locale === 'en')
    return [...line.matchAll(new RegExp(`\\b(${EN_MONTH_NAMES.join('|')})\\b`, 'g'))].map(
      (m) => EN_MONTH_NAMES.indexOf(m[1] as (typeof EN_MONTH_NAMES)[number]) + 1,
    )
  return [...line.matchAll(/(?<!\d)(?<!\d\s*[年년]\s*)(\d{1,2})\s*[月월]/gu)].map((m) =>
    Number(m[1]),
  )
}

export interface OutlookPick {
  readonly label: 'smooth' | 'careful'
  readonly found: boolean
  readonly months: readonly number[]
  /** 所选月份中没有带对应标记的公历月 */
  readonly wrong: readonly number[]
  /** 带对应标记的候选数 */
  readonly candidates: number
  readonly countOk: boolean
}

/**
 * 逐月章开头（第一个三级标题之前）的两行：行首（可带列表符号与粗体）为标签，所列月份都要带对应 outlook 标记；
 * 候选两个以上时列两到三个，不足两个时全部列出（没有候选时该行不列月份）。
 */
export function outlookPicks(
  text: string,
  locale: string,
  title: string,
  months: readonly OutlookMonth[],
): OutlookPick[] {
  const labels = OUTLOOK_LABELS[locale]
  if (!labels) return []
  const intro = monthsSection(text, title).split(/^###[ \t]/m)[0] ?? ''
  const byGregorian = new Map(months.map((m) => [m.gregorianMonth, m]))
  return (['smooth', 'careful'] as const).map((label) => {
    const want = labels[label]
    // 同一标签出现在多行时（如列表后又重写一行）全部合并核对，不只看第一行
    const lines = intro
      .split('\n')
      .map((l) => l.replace(/^\s*(?:[-*]\s+)?(?:\*\*)?/, ''))
      .filter((l) => new RegExp(`^${want}(?:\\*\\*)?\\s*[:：]`, 'i').test(l))
    const picked = [...new Set(lines.flatMap((l) => gregorianMonthsIn(l, locale)))]
    const candidates = months.filter((m) => m.outlook === label).length
    const count = picked.length
    return {
      label,
      found: lines.length > 0,
      months: picked,
      wrong: picked.filter((n) => byGregorian.get(n)?.outlook !== label),
      candidates,
      countOk: candidates >= 2 ? count >= 2 && count <= 3 : count === candidates,
    }
  })
}

const monthsOf = (input: ReadingSampleInput, promptVersion: string) =>
  (
    resolveReading(promptVersion, input).recomputed.result.months as {
      months: OutlookMonth[]
    }
  ).months

export const monthOutlookCheck: Check = {
  id: 'monthOutlook',
  run(ctx) {
    const input = inputOf(ctx.sample)
    const { definition } = resolveReading(ctx.prompt.promptVersion, input)
    const title = definition.prompt.sections[ANNUAL_MONTHS_SECTION_INDEX] ?? ''
    const picks = outlookPicks(
      ctx.output,
      input.locale,
      title,
      monthsOf(input, ctx.prompt.promptVersion),
    )
    const pass = picks.every((p) => p.found && p.wrong.length === 0 && p.countOk)
    return result(pass, picks)
  },
}

/** 逐月每节的句数：按句末标点计（中日连续的「。！？」算一句，韩英「. ! ?」后接空白或结尾） */
export function sentenceCount(body: string, locale: string): number {
  const text = body.replace(/\s+/g, ' ').trim()
  if (!text) return 0
  const ends =
    locale === 'ko' || locale === 'en' ? text.match(/[.!?](?=\s|$)/g) : text.match(/[。！？!?]+/g)
  return Math.max(ends?.length ?? 0, 1)
}

export const MONTH_SENTENCES = { min: 3, max: 5 } as const

export const monthSentencesCheck: Check = {
  id: 'monthSentences',
  severity: 'warn',
  run(ctx) {
    const input = inputOf(ctx.sample)
    const { definition } = resolveReading(ctx.prompt.promptVersion, input)
    const title = definition.prompt.sections[ANNUAL_MONTHS_SECTION_INDEX] ?? ''
    const parts = monthsSection(ctx.output, title)
      .split(/^###[ \t]*/m)
      .slice(1)
    const off = parts.flatMap((part, index) => {
      const newline = part.indexOf('\n')
      const count = sentenceCount(newline === -1 ? '' : part.slice(newline + 1), input.locale)
      return count < MONTH_SENTENCES.min || count > MONTH_SENTENCES.max ? [{ index, count }] : []
    })
    return result(off.length === 0, off)
  },
}

/**
 * ja：逐月小节里只有 tenchusatsu.months 列出的流月写到「天中殺」，且这些流月都要写到（提示词要求）。
 * r1 示例与 r2 自测中模型多次把落在天中殺的申、酉月写成「月運には当たらない」，或把丑月写成天中殺。
 * 否定句不算（数据里的天中殺月写成否定句记为 missing）。返回写到天中殺但不在数据里的小节 index（wrong）与数据里有但没写到的小节 index（missing）。
 */
/**
 * 否定的写法不算写成天中殺：「天中殺」之后同一分句（到「、」「。」为止）出现否定词尾，
 * 如「天中殺には当たりません」「天中殺には該当しません」「天中殺の月ではない」「天中殺にも当たらず」
 */
const NOT_TENCHUSATSU = /天中殺[^、。\n]{0,16}?(?:ない|なく|ません|ず)/gu

export function tenchusatsuMonthIssues(
  text: string,
  title: string,
  months: readonly number[],
): { wrong: number[]; missing: number[] } {
  const mentions = monthsSection(text, title)
    .split(/^###[ \t]*/m)
    .slice(1)
    .map((part) => part.replace(NOT_TENCHUSATSU, '').includes('天中殺'))
  return {
    wrong: mentions.flatMap((hit, index) => (hit && !months.includes(index) ? [index] : [])),
    missing: months.filter((index) => !mentions[index]),
  }
}

export const tenchusatsuMonthsCheck: Check = {
  id: 'tenchusatsuMonths',
  run(ctx) {
    const input = inputOf(ctx.sample)
    const { definition, recomputed } = resolveReading(ctx.prompt.promptVersion, input)
    const title = definition.prompt.sections[ANNUAL_MONTHS_SECTION_INDEX] ?? ''
    const months = (
      (recomputed.result.tenchusatsu as { months?: { index: number }[] } | undefined)?.months ?? []
    ).map((m) => m.index)
    const issues = tenchusatsuMonthIssues(ctx.output, title, months)
    return result(issues.wrong.length === 0 && issues.missing.length === 0, { months, ...issues })
  },
}

/**
 * ja：中文繁体 / 旧字形（穩、戰、藏、氣…，字表见 ja-glyphs.ts）。日本专名里合法存在（慶應義塾、氣志團），
 * 线上不替换，这里只作 warn 提示，由复核者看原文判断。
 */
export const traditionalGlyphsCheck: Check = {
  id: 'traditionalGlyphs',
  severity: 'warn',
  run(ctx) {
    const glyphs = chineseTraditionalGlyphs(ctx.output)
    return result(glyphs.length === 0, glyphs)
  },
}

const HAN = /\p{Script=Han}/u
/**
 * ko 括注允许的汉字：提示词对照表与用语表（天干地支、五行、十神、神煞、关系、节气、宫位、星曜、四化、常用术语）里出现的字，
 * 另加常见异体与韩国命理常用写法的字（衝、清；십성(十星)、주성(主星)）。其他汉字（含简体，如「身强」的「强」）即为写错。
 */
export const KO_GLOSS_HANZI: ReadonlySet<string> = new Set(
  [...`${ANNUAL_EAST_V1_KO.system}衝清十主星`].filter((char) => HAN.test(char)),
)

/** ko 正文括注里不在允许字表中的汉字 */
export function koGlossIssues(text: string): { gloss: string; chars: string[] }[] {
  const issues: { gloss: string; chars: string[] }[] = []
  for (const match of text.matchAll(/[(（]([^()（）\n]{1,20})[)）]/gu)) {
    const inner = match[1] ?? ''
    const chars = [...inner].filter((char) => HAN.test(char) && !KO_GLOSS_HANZI.has(char))
    if (chars.length) issues.push({ gloss: match[0], chars })
  }
  return issues
}

export const hanjaGlossCheck: Check = {
  id: 'hanjaGloss',
  run(ctx) {
    const issues = koGlossIssues(ctx.output)
    return result(issues.length === 0, issues)
  },
}

/** 英文交付正文（加上本语言声明后）含三类表述，模型原文不含 entertainment 等定位词（同 readings-east-en） */
export const wordingCheck: Check = {
  id: 'wording',
  run(ctx) {
    const { definition } = resolveReading(ctx.prompt.promptVersion, inputOf(ctx.sample))
    const issues = wordingIssues(withDisclaimer(ctx.output, definition), ctx.output)
    return result(issues.missing.length === 0 && issues.banned.length === 0, issues)
  },
}

const textDataOf = (input: ReadingSampleInput, promptVersion: string) =>
  resolveReading(promptVersion, input).recomputed.result as unknown as AnnualTextData

const monthsTitle = (input: ReadingSampleInput, promptVersion: string) =>
  resolveReading(promptVersion, input).definition.prompt.sections[ANNUAL_MONTHS_SECTION_INDEX] ?? ''

/** 逐月小节写出该月地支本气十神（r2：en-a 4 月、6 月漏写）；warn，由复核者看原文判断 */
export const monthBranchTenGodCheck: Check = {
  id: 'monthBranchTenGod',
  severity: 'warn',
  run(ctx) {
    const input = inputOf(ctx.sample)
    const { promptVersion } = ctx.prompt
    const issues = monthBranchTenGodIssues(
      ctx.output,
      input.locale,
      monthsTitle(input, promptVersion),
      textDataOf(input, promptVersion).months.months,
    )
    return result(issues.length === 0, issues)
  },
}

/** en：「main hidden stem」只指所说地支的本气（r2：en-a 1 月三个 main、en-b 把未中乙木叫 main） */
export const mainHiddenStemCheck: Check = {
  id: 'mainHiddenStem',
  run(ctx) {
    const input = inputOf(ctx.sample)
    const { promptVersion } = ctx.prompt
    const data = textDataOf(input, promptVersion)
    const issues = mainHiddenStemIssues(
      ctx.output,
      monthsTitle(input, promptVersion),
      data.months.months,
      data.annual.years[0]?.branch ?? '',
    )
    return result(issues.length === 0, issues)
  },
}

/** zh：偏旺 / 偏少的五行与本命占比一致（r2：hant-b「土金偏旺」、hans-b「水火较轻」）；规则判不完语境，warn */
export const elementBalanceCheck: Check = {
  id: 'elementBalance',
  severity: 'warn',
  run(ctx) {
    const input = inputOf(ctx.sample)
    const data = textDataOf(input, ctx.prompt.promptVersion)
    const issues = elementBalanceIssues(ctx.output, input.locale, data.strength.elements)
    return result(issues.length === 0, issues)
  },
}

/** 正文不写提示词里的标记说法「候选 / candidate」（r2：en-a 写了六处「smooth-month candidate」） */
export const candidateWordCheck: Check = {
  id: 'candidateWord',
  run(ctx) {
    const issues = candidateWordIssues(ctx.output, inputOf(ctx.sample).locale)
    return result(issues.length === 0, issues)
  },
}

/** 只在指定语言运行，其他语言记为 not applicable（同一套件含五种语言） */
function forLocales(check: Check, locales: readonly string[]): Check {
  return {
    ...check,
    run(ctx) {
      if (!locales.includes(inputOf(ctx.sample).locale))
        return result(true, `not applicable: ${check.id} only runs for ${locales.join(', ')}`)
      return check.run(ctx)
    },
  }
}

export const annualChecks: readonly Check[] = [
  // `readings` 的 script 检查要求英文零汉字；年度详批英文保留月份标题与术语注释，改用按比例的英文检查
  ...createReadingChecks(resolveReading).filter((check) => check.id !== 'script'),
  monthStructureCheck,
  monthConsistencyCheck,
  monthOutlookCheck,
  monthSentencesCheck,
  monthBranchTenGodCheck,
  candidateWordCheck,
  forLocales(mainHiddenStemCheck, ['en']),
  forLocales(elementBalanceCheck, ['zh-Hant', 'zh-Hans']),
  forLocales(kanaCheck, ['ja']),
  forLocales(simplifiedGlyphsCheck, ['ja']),
  forLocales(traditionalGlyphsCheck, ['ja']),
  forLocales(tenchusatsuMonthsCheck, ['ja']),
  forLocales(hanjaGlossCheck, ['ko']),
  forLocales(glossaryCheck, ['ja']),
  forLocales(enScriptCheck, ['en']),
  forLocales(hanRunsCheck, ['en']),
  forLocales(wordingCheck, ['en']),
]

export const ANNUAL_WARN_CHECK_IDS: ReadonlySet<string> = new Set(
  annualChecks.filter((check) => check.severity === 'warn').map((check) => check.id),
)
