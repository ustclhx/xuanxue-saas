import { createPaymentRuntime } from '@xuanxue/billing'
import type { SiteId } from '@xuanxue/config'
import { log } from '@xuanxue/shared/log'
import type { WebRuntime } from '../../server/runtime.ts'
import { templateConfig } from '../../server/template-config.ts'
import { readinessOrClosed } from '../billing/payment-readiness.server.ts'
import { cachedReadingAvailability } from '../readings/availability.ts'
import { pricingCache, REFRESH_RETRY_MS } from './pricing-cache.server.ts'
import type { ProjectPricingData } from './pricing-catalog.project.ts'
import type { PricingCatalog } from './pricing-data.ts'
import { readPricingCatalog } from './pricing-read.ts'
import { serverPricingSnapshot } from './pricing-snapshot.server.ts'
import { siteReadingPricing } from './reading-pricing.server.ts'

type PricingRuntime = Pick<WebRuntime, 'db' | 'config' | 'cache' | 'background'>

/**
 * 只有公开目录可跨请求复用，支付可用性始终按当前请求计算。项目附加数据（project）只在服务端使用，不进入公开响应。
 * `snapshot: true`：只能用构建快照（共享缓存为空或读取超时）时带上，快照里的价格来自构建期（部署构建没有业务库时是
 * 仓库示例），可买状态都未确认；定价页据此先显示加载态并在水合后重新读取，结构化数据不输出套餐报价。
 */
function publicPricing(runtime: PricingRuntime, full: PricingCatalog, snapshot: boolean) {
  const { project: _project, ...catalog } = full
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
    // 正常命中缓存时不加这个键，水合数据与以前相同
    ...(snapshot ? { snapshot: true as const } : {}),
  }
}

/**
 * 营销首页定价区块：只要套餐与价格。
 * `cachedOnly`：水合后的快重读只查内存与共享缓存，不调度读库（不唤醒数据库）。
 */
export async function readMarketingPricing(
  runtime: PricingRuntime,
  { cachedOnly = false }: { cachedOnly?: boolean } = {},
) {
  const cached = await pricingCache.read(runtime, serverPricingSnapshot, { refresh: !cachedOnly })
  return publicPricing(runtime, cached, cached === serverPricingSnapshot)
}

/** 本实例上次为补齐附加数据安排刷新的时间 */
let projectRefreshAt = Number.NEGATIVE_INFINITY

/**
 * 正式目录缺项目附加数据（滚动升级时共享缓存里是旧版本写入的目录）：详批开放状态未确认。
 * 本实例至多每分钟安排一次后台刷新，写好的目录随后由页面的快重读取到；不等常规的 5 分钟刷新。
 */
function refreshMissingProject(runtime: PricingRuntime) {
  const time = Date.now()
  if (!runtime.background || time < projectRefreshAt + REFRESH_RETRY_MS) return
  projectRefreshAt = time
  runtime.background.waitUntil(
    pricingCache.refresh(runtime.cache, (started) => readPricingCatalog(runtime.db, started)),
  )
}

/**
 * 公开定价页：本次请求只读一次目录（内存 → 共享缓存，没有时用构建快照），
 * 价格、购买状态、结构化数据与详批都从这同一份结果生成，不会一半正式一半快照。
 * 详批开放数据缺失（构建快照、旧版本写入的目录）时按「未确认」返回 `snapshot: true`，页面先显示加载态再重读，
 * 不当作「未开放」暂停出售积分包。只有支付渠道与 AI 配置按当前请求判定。
 * 应用区计费页与报告列表仍实时读取（getReadingPricing）。
 */
export async function readMarketingPricingPage(
  runtime: PricingRuntime & Pick<WebRuntime, 'ai'>,
  site: SiteId,
  locale: string,
  { cachedOnly = false }: { cachedOnly?: boolean } = {},
) {
  const catalog = await pricingCache.read(runtime, serverPricingSnapshot, { refresh: !cachedOnly })
  const fromSnapshot = catalog === serverPricingSnapshot
  if (!fromSnapshot && !catalog.project && !cachedOnly) refreshMissingProject(runtime)
  const confirmed = !fromSnapshot && catalog.project !== undefined
  return {
    catalog: publicPricing(runtime, catalog, !confirmed),
    readings: catalog.project ? await pageReadings(runtime, catalog.project, site, locale) : [],
    ...(confirmed ? {} : { snapshot: true as const }),
  }
}

/** 返回空列表时积分包暂停出售 */
async function pageReadings(
  runtime: Pick<WebRuntime, 'ai'>,
  { readings }: ProjectPricingData,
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

/** 项目附加数据的服务端读取：与公开目录同一份缓存与快照（pricing-catalog.project.ts）。 */
export async function readProjectPricing(
  runtime: Omit<PricingRuntime, 'config'>,
): Promise<ProjectPricingData | undefined> {
  return (await pricingCache.read(runtime, serverPricingSnapshot)).project
}
