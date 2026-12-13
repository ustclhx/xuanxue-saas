import type { AnnualOutlook, BaziChart, BirthInput, MonthlyMonth } from '@xuanxue/bazi'
import type { ZiweiYear } from '@xuanxue/bazi/ziwei'
import { calculateYearly } from './calculate.ts'
import { pickKeyMonth } from './key-month.ts'

export interface YearlyToolResult {
  readonly chart: BaziChart
  readonly outlook: AnnualOutlook
  /** 紫微流年（annual-report-2027 决策 4）；没填时辰时为 null */
  readonly ziwei: ZiweiYear | null
  /** 关键月预告：与本命关系最强的流月；十二个月都与本命无关时为 null */
  readonly keyMonth: MonthlyMonth | null
}

/** 页面回退计算。年份由调用方传入，计算分包不引用年份或路由数据，避免把它们拆成各页首批脚本里的公用分包。 */
export async function computeYearly(input: BirthInput, year: number): Promise<YearlyToolResult> {
  const { months, ...result } = await calculateYearly(input, year)
  return { ...result, keyMonth: pickKeyMonth(months) }
}
