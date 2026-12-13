import type { SiteId } from '@xuanxue/config'
import { READING_KINDS, type ReadingKind } from '@xuanxue/db'
import { templateConfig } from '../../server/template-config.ts'
import { readingDefinition, readingEvalPassed } from '../readings/catalog.ts'
import { readingSite } from '../readings/release.ts'
import { siteServesLocale } from '../site/site.ts'

/**
 * 公开定价只承诺本站、本语言目录中已开放且可生成的详批（与结果页解锁卡同一判定）。
 * 返回空列表表示本站详批尚未开放：定价页与计费页据此暂停出售积分包。
 * `availability` 由调用方决定数据来源：公开定价页用缓存目录（readMarketingReadingPricing），应用区实时读取。
 */
export async function siteReadingPricing(
  site: SiteId,
  locale: string,
  availability: (
    kind: ReadingKind,
  ) => Promise<{ readonly available: boolean; readonly credits: number }>,
) {
  // 另一站点的同语言（东方站 en，5b）在本站发布前不出售（site.ts siteServesLocale）
  if (!siteServesLocale(site, locale, templateConfig)) return []
  const readings = []
  for (const kind of READING_KINDS) {
    // 只列本站出售的组合（西方站 `en` 不含东方站英文八字 / 紫微）；未通过评测门槛的组合不在定价页承诺（与解锁卡同一判定）
    if (
      !readingDefinition(kind, locale) ||
      readingSite(kind, locale) !== site ||
      !readingEvalPassed(kind, locale)
    )
      continue
    const status = await availability(kind)
    if (status.available) readings.push({ kind, credits: status.credits })
  }
  return readings
}
