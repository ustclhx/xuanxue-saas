import { yearFortune, yearMonths, yearStartsAt } from '@xuanxue/bazi'
import { BRANCH_HANZI, STEM_HANZI } from '../src/features/tools/bazi/glyphs.ts'
import { contentYear } from '../src/features/tools/build-date.ts'

const BEIJING_OFFSET_MS = 8 * 3600_000

/**
 * 首页年度色带的历法数据（openspec annual-report-2027 design 决策 5）：构建时用排盘引擎算出目标年份
 * （12 月 1 日起算下一年，与季节窗口同一起点）的年干支、立春的公历日期（北京时间）与寅月到丑月的干支、公历月，
 * 由 vite.config.ts 注入页面（`__ANNUAL_MONTHS__`，features/marketing/home-hub/annual-months.ts 读取）。
 * 首页因此不下载历法库，预渲染与水合用同一份数据；换年后小标里的立春日期跟着重新算，不用改文案。
 */
export function resolveAnnualMonths(buildDate: string) {
  const year = contentYear(buildDate)
  const lichun = new Date(Date.parse(yearStartsAt(year)) + BEIJING_OFFSET_MS)
  // 年干支与日主无关，十神一项不用
  const { stem, branch } = yearFortune(year, 0)
  return {
    year,
    pillar: { stem, branch },
    lichun: { month: lichun.getUTCMonth() + 1, day: lichun.getUTCDate() },
    months: yearMonths(year).map(({ stem, branch, gregorianMonth }) => ({
      stem,
      branch,
      gregorianMonth,
    })),
  }
}

/**
 * 目标年份的年干支字形（「丁未」），由 vite.config.ts 单独注入（`__ANNUAL_YEAR_MARK__`，featured.ts 读取）：
 * 季节位与色带的大字用它；featured.ts 进全站页头，只带这两个字。
 */
export function resolveAnnualYearMark(buildDate: string) {
  const { year, pillar } = resolveAnnualMonths(buildDate)
  return { year, mark: `${STEM_HANZI[pillar.stem]}${BRANCH_HANZI[pillar.branch]}` }
}
