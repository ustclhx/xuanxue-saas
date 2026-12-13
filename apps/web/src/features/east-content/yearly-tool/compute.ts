import type { AnnualOutlook, BaziChart, BirthInput, MonthlyMonth } from '@xuanxue/bazi'
import type { ZiweiYear } from '@xuanxue/bazi/ziwei'
import { calculateYearly } from './calculate.ts'
import { pickKeyMonth } from './key-month.ts'
import { YEARLY_TOOL_YEAR } from './paths.ts'

export interface YearlyToolResult {
  readonly chart: BaziChart
  readonly outlook: AnnualOutlook
  /** 紫微流年（annual-report-2027 决策 4）；没填时辰时为 null */
  readonly ziwei: ZiweiYear | null
  /** 关键月预告：与本命关系最强的流月；十二个月都与本命无关时为 null */
  readonly keyMonth: MonthlyMonth | null
}

export async function computeYearly(input: BirthInput): Promise<YearlyToolResult> {
  const { months, ...result } = await calculateYearly(input, YEARLY_TOOL_YEAR)
  return { ...result, keyMonth: pickKeyMonth(months) }
}
