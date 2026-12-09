import type { Check, CheckResult } from '@xuanxue/evals'
import {
  ANNUAL_MONTHS_SECTION_INDEX,
  annualMonthPairs,
  annualMonthStructure,
  annualMonthStructurePassed,
} from '../../apps/web/src/features/readings/annual-months.ts'
import { withDisclaimer } from '../../apps/web/src/features/readings/catalog.ts'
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
 * - 语言专属：ja 沿用 readings-ja 的假名比例、简体字形与术语表；en 沿用 readings-east-en 的文字比例与声明表述。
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

/** 英文交付正文（加上本语言声明后）含三类表述，模型原文不含 entertainment 等定位词（同 readings-east-en） */
export const wordingCheck: Check = {
  id: 'wording',
  run(ctx) {
    const { definition } = resolveReading(ctx.prompt.promptVersion, inputOf(ctx.sample))
    const issues = wordingIssues(withDisclaimer(ctx.output, definition), ctx.output)
    return result(issues.missing.length === 0 && issues.banned.length === 0, issues)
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
  forLocales(kanaCheck, ['ja']),
  forLocales(simplifiedGlyphsCheck, ['ja']),
  forLocales(glossaryCheck, ['ja']),
  forLocales(enScriptCheck, ['en']),
  forLocales(hanRunsCheck, ['en']),
  forLocales(wordingCheck, ['en']),
]

export const ANNUAL_WARN_CHECK_IDS: ReadonlySet<string> = new Set(
  annualChecks.filter((check) => check.severity === 'warn').map((check) => check.id),
)
