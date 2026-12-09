import { personalMonth } from '@xuanxue/numerology'
import { digitRoot, type PersonalYearResult, personalYearOf } from '../personal-year/calc.ts'
import type { PersonalYearNumber } from '../personal-year/paths.ts'
import { YEARLY_FORECAST_YEAR } from './paths.ts'

/**
 * 年度报告页的免费数字（annual-report-2027 design 决策 7）：报告年的个人年与 12 个个人月。
 * 个人年复用 personal year 计算器（同一引擎、同样化为 1–9，与 `/personal-year-number` 结果一致）；
 * 个人月用 `@xuanxue/numerology` 的 `personalMonth`（年度详批复算同一函数），再化为 1–9 与个人年口径一致。
 * 出生年不参与个人年与个人月的计算。
 */

export interface PersonalMonthCell {
  /** 公历月 1–12 */
  readonly month: number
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
    return { month: i + 1, value: digitRoot(result.value) as PersonalYearNumber }
  })
  return { year, months }
}
