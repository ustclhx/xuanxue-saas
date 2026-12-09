import { personalMonth } from '@xuanxue/numerology'
import { digitRoot, type PersonalYearResult, personalYearOf } from '../personal-year/calc.ts'
import type { PersonalYearNumber } from '../personal-year/paths.ts'
import { YEARLY_FORECAST_YEAR } from './paths.ts'

/**
 * 年度报告页的免费数字（annual-report-2027 design 决策 7）：报告年的个人年与 12 个个人月。
 * 个人年复用 personal year 计算器（同一引擎）；个人月用 `@xuanxue/numerology` 的 `personalMonth`。
 * 引擎原值（个人年保留 11、22、33，个人月保留 11、22）与年度详批 annual-west 的复算一致；页面把主数写成
 * 「22/4」「11/2」（主数/约简数），主题、关键词、说明与年份数页链接按约简数（1–9）取，与 personal year 计算器同一读法。
 * 出生年不参与个人年与个人月的计算。
 */

export interface PersonalMonthCell {
  /** 公历月 1–12 */
  readonly month: number
  /** 引擎原值（可能为主数 11、22） */
  readonly engine: number
  /** 数字根 1–9：关键词按它取 */
  readonly value: PersonalYearNumber
}

export interface YearlyNumbers {
  readonly year: PersonalYearResult
  readonly months: readonly PersonalMonthCell[]
}

export function yearlyNumbers(birth: {
  readonly year: number
  readonly month: number
  readonly day: number
}): YearlyNumbers | null {
  const year = personalYearOf({ month: birth.month, day: birth.day, year: YEARLY_FORECAST_YEAR })
  if (!year) return null
  const months = Array.from({ length: 12 }, (_, i) => {
    const result = personalMonth(
      { year: birth.year, month: birth.month, day: birth.day },
      { year: YEARLY_FORECAST_YEAR, month: i + 1 },
    )
    return {
      month: i + 1,
      engine: result.value,
      value: digitRoot(result.value) as PersonalYearNumber,
    }
  })
  return { year, months }
}
