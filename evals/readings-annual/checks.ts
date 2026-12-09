import type { Check, CheckResult } from '@xuanxue/evals'
import { withDisclaimer } from '../../apps/web/src/features/readings/catalog.ts'
import { fixMonths, readingGuardMonths } from '../../apps/web/src/features/readings/guard.ts'
import { createReadingChecks, sectionBody } from '../readings/checks.ts'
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
 * - `monthConsistency`（spec「月份一致」）：「十二个月逐月」章恰好十二个小节，标题与数据中的 heading 一致、按序；
 *   正文「7月（丁未月）」这类公历月与干支的配对都与数据一致；逐月章内出现的「X 干支月」都是本年的流月。
 * - 语言专属：ja 沿用 readings-ja 的假名比例、简体字形与术语表；en 沿用 readings-east-en 的文字比例与声明表述。
 */

const HANZI_PAIR = '[甲乙丙丁戊己庚辛壬癸][子丑寅卯辰巳午未申酉戌亥]'
const HANGUL_PAIR = '[갑을병정무기경신임계][자축인묘진사오미신유술해]'
const PINYIN_PAIR =
  '(?:Jia|Yi|Bing|Ding|Wu|Ji|Geng|Xin|Ren|Gui) (?:Zi|Chou|Yin|Mao|Chen|Si|Wu|Wei|Shen|You|Xu|Hai)'

const result = (pass: boolean, detail?: unknown): CheckResult =>
  detail === undefined ? { pass } : { pass, detail: JSON.stringify(detail) }

const inputOf = (sample: { input: unknown }) => sample.input as ReadingSampleInput

type MonthData = { heading: string; stem: string; branch: string }

/** 逐月章内写成「干支月」的流月（不含「月柱」「月令」）；返回不属于本年十二流月的写法 */
export function unknownMonthNames(body: string, locale: string, valid: readonly string[]) {
  const pattern =
    locale === 'ko'
      ? new RegExp(`(${HANGUL_PAIR})(?:[(（]${HANZI_PAIR}[)）])?월`, 'g')
      : locale === 'en'
        ? new RegExp(`(${PINYIN_PAIR}) month`, 'g')
        : new RegExp(`(${HANZI_PAIR})月(?![柱令])`, 'g')
  return [...new Set([...body.matchAll(pattern)].map((m) => m[1] as string))].filter(
    (name) => !valid.includes(name),
  )
}

export function checkMonthHeadings(body: string, expected: readonly string[]) {
  const headings = [...body.matchAll(/^###[ \t]*(.+?)[ \t]*$/gm)].map((m) => m[1] as string)
  const mismatched = expected.flatMap((want, i) =>
    headings[i]?.startsWith(want) ? [] : [{ index: i, expected: want, found: headings[i] ?? null }],
  )
  return { count: headings.length, mismatched }
}

export const monthConsistencyCheck: Check = {
  id: 'monthConsistency',
  run(ctx) {
    const input = inputOf(ctx.sample)
    const { definition, recomputed } = resolveReading(ctx.prompt.promptVersion, input)
    const months = (recomputed.result.months as { months: MonthData[] }).months
    const title = definition.prompt.sections[5] ?? ''
    const body = sectionBody(ctx.output, title) ?? ''
    const headings = checkMonthHeadings(
      body,
      months.map((m) => m.heading),
    )
    const guard = readingGuardMonths(input.kind)
    const valid = guard.flatMap((m) =>
      input.locale === 'ko'
        ? [m.ganzhi.hangul]
        : input.locale === 'en'
          ? [m.ganzhi.pinyin]
          : [m.ganzhi.hanzi],
    )
    const unknown = unknownMonthNames(body, input.locale, valid)
    // 被评正文已经过兜底；再跑一次仍有改动或无法判断的标题，说明配对与数据不一致
    const pairs = fixMonths(ctx.output, guard, input.locale)
    return result(
      headings.count === 12 &&
        headings.mismatched.length === 0 &&
        unknown.length === 0 &&
        pairs.months === 0 &&
        pairs.unresolved === 0,
      { headings, unknown, pairs: { fixable: pairs.months, unresolved: pairs.unresolved } },
    )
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
