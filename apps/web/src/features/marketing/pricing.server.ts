import { createPaymentRuntime } from '@xuanxue/billing'
import type { SiteId } from '@xuanxue/config'
import { log } from '@xuanxue/shared/log'
import type { WebRuntime } from '../../server/runtime.ts'
import { templateConfig } from '../../server/template-config.ts'
import { readinessOrClosed } from '../billing/payment-readiness.server.ts'
import { cachedReadingAvailability } from '../readings/availability.ts'
import { pricingCache } from './pricing-cache.server.ts'
import type { PricingCatalog } from './pricing-data.ts'
import { serverPricingSnapshot } from './pricing-snapshot.server.ts'
import { siteReadingPricing } from './reading-pricing.server.ts'

type PricingRuntime = Pick<WebRuntime, 'publicDb' | 'config' | 'cache' | 'background'>

/** 只有公开目录可跨请求复用，支付可用性始终按当前请求计算。 */
function publicPricing(runtime: PricingRuntime, full: PricingCatalog) {
  // 详批原始数据（设置与模型）只在服务端判定用，不下发浏览器
  const { readings: _readings, ...catalog } = full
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

/** 营销首页定价区块：只要套餐与价格 */
export async function readMarketingPricing(runtime: PricingRuntime) {
  return publicPricing(runtime, await pricingCache.read(runtime, serverPricingSnapshot))
}

/**
 * 公开定价页：本次请求只读一次目录（内存 → 共享缓存；两者都没有时限时实时读取，超时才用构建快照），
 * 价格、购买状态、结构化数据与详批都从这同一份结果生成，不会一半实时一半快照。
 * 只有支付渠道与 AI 配置按当前请求判定。应用区计费页与报告列表仍实时读取（getReadingPricing）。
 */
export async function readMarketingPricingPage(
  runtime: PricingRuntime & Pick<WebRuntime, 'ai'>,
  site: SiteId,
  locale: string,
) {
  const catalog = await pricingCache.read(runtime, serverPricingSnapshot)
  return {
    catalog: publicPricing(runtime, catalog),
    readings: await pageReadings(runtime, catalog, site, locale),
  }
}

/** 返回空列表时积分包暂停出售 */
async function pageReadings(
  runtime: Pick<WebRuntime, 'ai'>,
  { readings }: PricingCatalog,
  site: SiteId,
  locale: string,
) {
  if (!templateConfig.billing.enabled || !templateConfig.ai.text.enabled) return []
  try {
    const env = runtime.ai?.available ? runtime.ai.value.config : null
    return await siteReadingPricing(site, locale, async (kind) =>
      cachedReadingAvailability(readings, kind, env),
    )
  } catch (error) {
    log.warn('readings.pricing_failed', { error })
    return []
  }
}
