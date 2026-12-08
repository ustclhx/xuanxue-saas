/**
 * 构建日期（UTC，YYYY-MM-DD）的唯一来源：vite.config.ts 把它注入页面（`__BUILD_DATE__`，features/tools/build-date.ts 读取），
 * 并交给 scripts/og-images.ts 生成分享图，页面与分享图里按构建日期生成的年份因此一致。
 * 环境变量 BUILD_DATE 只用于本地验收其他日期的版式（季节位切换、小标到期、年份换年）；未设置时取当天。
 */
export function resolveBuildDate(
  env: Readonly<Record<string, string | undefined>> = process.env,
  now: Date = new Date(),
): string {
  const date = env.BUILD_DATE ?? now.toISOString().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`BUILD_DATE 应为 YYYY-MM-DD：${date}`)
  return date
}
