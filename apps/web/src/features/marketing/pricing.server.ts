import { createPaymentRuntime } from '@xuanxue/billing'
import { AppError } from '@xuanxue/shared'
import type { WebRuntime } from '../../server/runtime.ts'
import { templateConfig } from '../../server/template-config.ts'
import { createPricingCache } from './pricing-data.ts'
import { readPricingCatalog } from './pricing-read.ts'
import { pricingSnapshot } from './pricing-snapshot.ts'

const readCached = createPricingCache(pricingSnapshot)

/** 数据库不可达和支付未配置时，公开页仍展示快照并禁用购买。 */
export async function readMarketingPricing(
  runtime: Pick<WebRuntime, 'publicDb' | 'config' | 'cache'>,
) {
  const catalog = await readCached(() => readPricingCatalog(runtime.publicDb))
  let providers: ReturnType<typeof createPaymentRuntime>['readiness']
  try {
    providers = createPaymentRuntime(runtime.config, templateConfig.billing.providers, {
      cache: runtime.cache,
    }).readiness
  } catch (error) {
    if (!(error instanceof AppError) || error.status !== 503) throw error
    // 公开页面保留定价内容，支付配置错误时关闭全部购买入口。
    providers = templateConfig.billing.providers.map((id) => ({ id, available: false }))
  }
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
