import { yearMonths } from '@xuanxue/bazi'
import { contentYear } from '../src/features/tools/build-date.ts'

/**
 * 首页年度色带的十二个月（openspec annual-report-2027 design 决策 5）：构建时用排盘引擎算出目标年份
 * （12 月 1 日起算下一年，与季节窗口同一起点）从寅月到丑月的干支与公历月，由 vite.config.ts 注入页面
 * （`__ANNUAL_MONTHS__`，features/marketing/home-hub/annual-months.ts 读取）。
 * 首页因此不下载历法库，预渲染与水合用同一份数据。
 */
export function resolveAnnualMonths(buildDate: string) {
  const year = contentYear(buildDate)
  return {
    year,
    months: yearMonths(year).map(({ stem, branch, gregorianMonth }) => ({
      stem,
      branch,
      gregorianMonth,
    })),
  }
}
