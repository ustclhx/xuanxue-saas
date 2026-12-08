/**
 * 构建日期（UTC，YYYY-MM-DD）：首页季节位与小标按它取舍（openspec content-growth-v2-tools 决策 5）。
 * 构建产物中是 vite.config.ts 注入的常量，服务端与客户端一致；单元测试与 Node 脚本中取当天，
 * 需要固定日期的测试把日期作为参数传入。
 */
export const BUILD_DATE: string =
  typeof __BUILD_DATE__ === 'string' ? __BUILD_DATE__ : new Date().toISOString().slice(0, 10)

/**
 * 构建期目标年份：12 月 1 日起算下一年，与首页季节位的年份窗口同一起点（features/marketing/home-hub/featured.ts
 * 的 yearWindow，`${year - 1}-12-01` 起显示该年）。常青页面（如 personal year 计算器）标题里的年份按它生成，
 * 跨年后重新构建即更新，不在内容里写死年份。
 */
export function contentYear(today: string = BUILD_DATE): number {
  const year = Number(today.slice(0, 4))
  return today.slice(5) >= '12-01' ? year + 1 : year
}

/** 内容里表示目标年份的占位 */
export const YEAR_PLACEHOLDER = '{year}'

/** 把文案里的年份占位换成构建期目标年份 */
export function withContentYear(text: string, today: string = BUILD_DATE): string {
  return text.replaceAll(YEAR_PLACEHOLDER, String(contentYear(today)))
}
