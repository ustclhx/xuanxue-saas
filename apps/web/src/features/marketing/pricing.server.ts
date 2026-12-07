import { createPaymentRuntime } from '@xuanxue/billing'
import type { WebRuntime } from '../../server/runtime.ts'
import { templateConfig } from '../../server/template-config.ts'
import { readinessOrClosed } from '../billing/payment-readiness.server.ts'
import { createPricingCache } from './pricing-data.ts'
import { readPricingCatalog } from './pricing-read.ts'
import { pricingSnapshot } from './pricing-snapshot.ts'

const readCached = createPricingCache(pricingSnapshot)

/** 数据库不可达和支付未配置时，公开页仍展示快照并禁用购买。 */
export async function readMarketingPricing(
  runtime: Pick<WebRuntime, 'publicDb' | 'config' | 'cache'>,
) {
  const catalog = await readCached(() => readPricingCatalog(runtime.publicDb))
  // 公开页面保留定价内容，支付未配置或配置错误时关闭全部购买入口。
  const providers = readinessOrClosed(() =>
    createPaymentRuntime(runtime.config, templateConfig.billing.providers, {
      appId: templateConfig.billing.appId,
      cache: runtime.cache,
    }),
  )
  return {
    ...catalog,
    providers,
    // 未在 template.config 启用的付款方式（如关闭中的 PayPal）的价格不下发，公开页与水合数据都不出现
    prices: catalog.prices
      .filter((price) => providers.some((p) => p.id === price.provider))
      .map((price) => ({
        ...price,
        available: price.available && providers.some((p) => p.id === price.provider && p.available),
      })),
  }
}
