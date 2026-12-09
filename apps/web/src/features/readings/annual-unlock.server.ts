import { type AnnualSite, annualKindOf, annualUnlockKind } from './annual-report.ts'
import { loadReadingAvailability, type ReadingAvailabilityDeps } from './availability.ts'
import { readingDefinition, readingEvalPassed } from './catalog.ts'

/**
 * 年度报告页解锁卡的详批类型（annual-report-2027 design 决策 4、7，spec「年度详批开关回退」）：
 * 与解锁卡报价（`getReadingOffer`）同一判定——该语言有本站年度详批（东方站 annual-east、西方站 annual-west）的定义、
 * 通过评测门槛（管理员预览除外）、运行时开关打开且模型与 Provider 可用时返回它，否则回退到终身详批
 * （东方站 bazi-full，韩语 saju-full；西方站 numerology-full）。annual-west 提示词注册前没有定义，西方站一律回退。
 * 设置经 KV 缓存读取，后台关闭开关后最多 60 秒回退。
 */
export async function annualUnlockKindFor(
  deps: ReadingAvailabilityDeps,
  locale: string,
  options: {
    readonly adminPreview?: boolean | undefined
    readonly site?: AnnualSite | undefined
  } = {},
) {
  const site = options.site ?? 'east'
  const kind = annualKindOf(site)
  if (!readingDefinition(kind, locale)) return annualUnlockKind(locale, false, site)
  if (!options.adminPreview && !readingEvalPassed(kind, locale))
    return annualUnlockKind(locale, false, site)
  const status = await loadReadingAvailability(deps, kind, options)
  return annualUnlockKind(locale, status.available, site)
}
