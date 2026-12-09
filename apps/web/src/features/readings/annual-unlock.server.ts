import { ANNUAL_EAST_KIND, annualUnlockKind } from './annual-report.ts'
import { loadReadingAvailability, type ReadingAvailabilityDeps } from './availability.ts'
import { readingDefinition, readingEvalPassed } from './catalog.ts'

/**
 * 流年页解锁卡的详批类型（annual-report-2027 design 决策 4、spec「年度详批开关回退」）：
 * 与解锁卡报价（`getReadingOffer`）同一判定——该语言有 annual-east 定义、通过评测门槛（管理员预览除外）、
 * 运行时开关打开且模型与 Provider 可用时返回 `annual-east`，否则回退到 bazi-full（韩语 saju-full）。
 * 设置经 KV 缓存读取，后台关闭开关后最多 60 秒回退。
 */
export async function annualUnlockKindFor(
  deps: ReadingAvailabilityDeps,
  locale: string,
  options: { readonly adminPreview?: boolean | undefined } = {},
) {
  if (!readingDefinition(ANNUAL_EAST_KIND, locale)) return annualUnlockKind(locale, false)
  if (!options.adminPreview && !readingEvalPassed(ANNUAL_EAST_KIND, locale))
    return annualUnlockKind(locale, false)
  const status = await loadReadingAvailability(deps, ANNUAL_EAST_KIND, options)
  return annualUnlockKind(locale, status.available)
}
