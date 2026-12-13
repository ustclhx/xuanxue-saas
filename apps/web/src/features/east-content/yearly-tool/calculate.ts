import type { BirthInput } from '@xuanxue/bazi'
import { computeBaziChart, loadBazi, loadZiwei } from '../../tools/bazi/engine.ts'

/**
 * 先排盘，再用同一个引擎 chunk 算 2027 一年的流年数据（design 决策 6）。
 * 填了时辰时另载紫微 chunk 算流年命宫与四化；没填时辰不加载 iztro。
 */
export async function calculateYearly(input: BirthInput, year: number) {
  const [chart, engine, ziweiEngine] = await Promise.all([
    computeBaziChart(input),
    loadBazi(),
    input.time === null ? null : loadZiwei(),
  ])
  const horoscope = ziweiEngine?.ziweiHoroscope(input, { startYear: year, years: 1 })
  return {
    chart,
    outlook: engine.annualOutlook(chart, { startYear: year, years: 1 }),
    ziwei: horoscope?.status === 'ok' ? (horoscope.years[0] ?? null) : null,
    months: engine.monthlyOutlook(chart, year).months,
  }
}
