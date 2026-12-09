import type { Branch, Stem } from '@xuanxue/bazi'

/** 色带月份行的一格：该月干支与起始节气所在的公历月（`@xuanxue/bazi` 的 `yearMonths`） */
export interface AnnualMonth {
  readonly stem: Stem
  readonly branch: Branch
  readonly gregorianMonth: number
}

/**
 * 某年从寅月到丑月的十二个月。构建产物中是 vite.config.ts 用 `yearMonths` 算好注入的常量
 * （scripts/annual-months.ts，只含构建日期对应的目标年份），首页不加载排盘引擎；
 * 单元测试与 Node 脚本中未定义，需要月份的测试把 `yearMonths(year)` 的结果作为参数传入。
 */
export function annualMonths(year: number): readonly AnnualMonth[] {
  if (typeof __ANNUAL_MONTHS__ === 'undefined' || __ANNUAL_MONTHS__.year !== year) return []
  return __ANNUAL_MONTHS__.months
}
