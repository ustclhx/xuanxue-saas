import { createPaymentRuntime } from '@xuanxue/billing'
import type { SiteId } from '@xuanxue/config'
import type { WebRuntime } from '../../server/runtime.ts'
import { templateConfig } from '../../server/template-config.ts'
import { readinessOrClosed } from '../billing/payment-readiness.server.ts'
import { cachedReadingAvailability } from '../readings/availability.ts'
import { pricingCache } from './pricing-cache.server.ts'
import { serverPricingSnapshot } from './pricing-snapshot.server.ts'
import { siteReadingPricing } from './reading-pricing.server.ts'

/** 只有公开目录可跨请求复用，支付可用性始终按当前请求计算。 */
export async function readMarketingPricing(
  runtime: Pick<WebRuntime, 'publicDb' | 'config' | 'cache' | 'background'>,
) {
  // 详批原始数据（设置与模型）只在服务端判定用，不下发浏览器
  const { readings: _readings, ...catalog } = await pricingCache.read(
    runtime,
    serverPricingSnapshot,
  )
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

/**
 * 公开定价页的详批价格：读同一份缓存目录（内存 → 共享缓存 → 构建快照，后台刷新），访客请求不等数据库。
 * 只有 AI 配置按当前请求判定。构建快照同样带详批开放数据，冷请求与缓存命中时显示一致。
 * 应用区计费页与报告列表仍实时读取（getReadingPricing）。
 */
export async function readMarketingReadingPricing(
  runtime: Pick<WebRuntime, 'publicDb' | 'cache' | 'background' | 'ai'>,
  site: SiteId,
  locale: string,
) {
  const { readings } = await pricingCache.read(runtime, serverPricingSnapshot)
  const env = runtime.ai?.available ? runtime.ai.value.config : null
  return siteReadingPricing(site, locale, async (kind) =>
    cachedReadingAvailability(readings, kind, env),
  )
}
