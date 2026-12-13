import type { AnnualOutlook, BaziChart, BirthInput, MonthlyMonth } from '@xuanxue/bazi'
import type { ZiweiYear } from '@xuanxue/bazi/ziwei'
import { computeBaziChart, loadBazi, loadZiwei } from '../../tools/bazi/engine.ts'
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

/**
 * 先排盘，再用同一个引擎 chunk 算 2027 一年的流年数据（design 决策 6）。
 * 填了时辰时另载紫微 chunk 算流年命宫与四化；没填时辰不加载 iztro。
 */
export async function computeYearly(input: BirthInput): Promise<YearlyToolResult> {
  const [chart, engine, ziweiEngine] = await Promise.all([
    computeBaziChart(input),
    loadBazi(),
    input.time === null ? null : loadZiwei(),
  ])
  const horoscope = ziweiEngine?.ziweiHoroscope(input, { startYear: YEARLY_TOOL_YEAR, years: 1 })
  return {
    chart,
    outlook: engine.annualOutlook(chart, { startYear: YEARLY_TOOL_YEAR, years: 1 }),
    ziwei: horoscope?.status === 'ok' ? (horoscope.years[0] ?? null) : null,
    keyMonth: pickKeyMonth(engine.monthlyOutlook(chart, YEARLY_TOOL_YEAR).months),
  }
}
