import { toMajor } from '@xuanxue/billing/currency'
import { brandName, type SiteId, siteBrandName } from '@xuanxue/config'
import { templateConfig } from '../../server/template-config.ts'
import { planDisplayName } from '../billing/plan-name.ts'
import type { PricingCatalog } from '../marketing/pricing-data.ts'
import { absoluteUrl, localizedPath, ogImagePath } from './metadata.ts'
import { context } from './structured-data.ts'

// 只有定价页用：单独成文件，套餐名称的六种语言文案不进其他页面（含首页）的脚本
/** 金额转换与定价页一致：套餐目录中的整数以最小货币单位保存。 */
export function pricingData(
  catalog: PricingCatalog,
  appUrl: string,
  locale: string,
  site?: SiteId,
) {
  return catalog.plans.flatMap((plan) => {
    const prices = catalog.prices.filter((price) => price.planId === plan.id)
    if (prices.length === 0) return []
    return [
      {
        '@context': context,
        '@type': 'Product',
        name: planDisplayName(plan),
        description: `${plan.credits} credits`,
        productID: plan.key,
        brand: {
          '@type': 'Brand',
          name: site
            ? siteBrandName(templateConfig, site, locale)
            : brandName(templateConfig, locale),
        },
        image: absoluteUrl(appUrl, ogImagePath({ path: '/pricing', locale, site })),
        offers: prices.map((price) => ({
          '@type': 'Offer',
          // 按币种指数换算主单位（KRW 无小数）
          price: toMajor(price.amount, price.currency),
          priceCurrency: price.currency.toUpperCase(),
          url: absoluteUrl(appUrl, localizedPath('/pricing', locale)),
          availability: price.available
            ? 'https://schema.org/InStock'
            : 'https://schema.org/OutOfStock',
        })),
      },
    ]
  })
}
