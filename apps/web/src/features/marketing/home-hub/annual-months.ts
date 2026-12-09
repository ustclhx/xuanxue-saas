import type { Branch, Stem } from '@xuanxue/bazi'

/** 色带月份行的一格：该月干支与起始节气所在的公历月（`@xuanxue/bazi` 的 `yearMonths`） */
export interface AnnualMonth {
  readonly stem: Stem
  readonly branch: Branch
  readonly gregorianMonth: number
}

/** 色带用到的某年历法数据 */
export interface AnnualCalendar {
  /** 该年干支（季节位与色带的大字、小标） */
  readonly pillar: { readonly stem: Stem; readonly branch: Branch }
  /** 该年立春的公历日期（北京时间），小标后一句用 */
  readonly lichun: { readonly month: number; readonly day: number }
  /** 寅月到丑月的十二个月 */
  readonly months: readonly AnnualMonth[]
}

/**
 * 某年的年干支、立春日期与十二个月。构建产物中是 vite.config.ts 用排盘引擎算好注入的常量
 * （scripts/annual-months.ts，只含构建日期对应的目标年份），首页不加载排盘引擎；
 * 单元测试与 Node 脚本中未定义（返回 null），需要的测试把 `resolveAnnualMonths` 的结果作为参数传入。
 */
export function annualCalendar(year: number): AnnualCalendar | null {
  if (typeof __ANNUAL_MONTHS__ === 'undefined' || __ANNUAL_MONTHS__.year !== year) return null
  return __ANNUAL_MONTHS__
}
