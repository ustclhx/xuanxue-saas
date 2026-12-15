import { providerSettlesIn } from '@xuanxue/billing/currency'
import { createDb } from '@xuanxue/db'
import { log } from '@xuanxue/shared/log'
import type { Plugin } from 'vite'
import { EXAMPLE_CATALOG, SUBSCRIPTION_PROVIDERS } from '../../../packages/billing/src/catalog.ts'
import type { PricingCatalog } from '../src/features/marketing/pricing-data.ts'
import { readPricingCatalog } from '../src/features/marketing/pricing-read.ts'

/**
 * 只保留 template.config 启用的付款方式的价格（如 PayPal 关闭时去掉其价格）；
 * 启用但暂不可购买的价格保留，页面照常显示为不可购买。
 */
export function withEnabledProviders(
  catalog: PricingCatalog,
  providers: readonly string[],
): PricingCatalog {
  return {
    ...catalog,
    prices: catalog.prices.filter((price) => providers.includes(price.provider)),
  }
}

/** CI 无数据库时使用同一份仓库示例，示例价格不作为结账凭据。只展示当前在售（active）的套餐。 */
export function examplePricingCatalog(
  providers: readonly string[] = ['stripe', 'paypal'],
): PricingCatalog {
  const active = EXAMPLE_CATALOG.filter((plan) => plan.active)
  return {
    plans: active.map((plan) => ({
      id: `example:${plan.key}`,
      key: plan.key,
      name: plan.name,
      type: plan.type,
      credits: plan.credits,
      creditExpiryDays: plan.creditExpiryDays,
      features: plan.features,
    })),
    prices: active.flatMap((plan) =>
      (['stripe', 'paypal'] as const)
        .filter((provider) => providers.includes(provider))
        .flatMap((provider) =>
          plan.prices
            // 与 seed 同一规则：PayPal 只有 USD 且不卖订阅
            .filter(
              (price) =>
                providerSettlesIn(provider, price.currency) &&
                (price.interval === null || SUBSCRIPTION_PROVIDERS.includes(provider)),
            )
            .map((price) => ({
              ...price,
              id: `example:${plan.key}:${provider}:${price.interval}:${price.currency}`,
              planId: `example:${plan.key}`,
              provider,
              active: false,
              available: false,
            })),
        ),
    ),
  }
}

/** `providers` 为 template.config 的 billing.providers：数据库路径与示例回退都只保留启用的付款方式 */
export async function buildPricingSnapshot(
  connectionString: string | undefined,
  providers: readonly string[],
): Promise<PricingCatalog> {
  try {
    if (!connectionString) throw new Error('No build database configured')
    // 构建脚本拥有此连接；业务公开读取只借用运行时 facade。
    const db = createDb(connectionString)
    try {
      // 详批原始数据（设置与模型）一并读出：只经服务端专用的快照常量嵌入 Worker（见 pricingSnapshotPlugin）
      return withEnabledProviders(await readPricingCatalog(db), providers)
    } finally {
      await db.$client.end({ timeout: 1 })
    }
  } catch {
    log.warn('pricing.build_fallback', { message: '构建期套餐读取失败，使用仓库示例数据' })
    return examplePricingCatalog(providers)
  }
}

// TanStack Start 构建会重新加载 Vite 配置；同一构建进程只读取数据库一次。
const buildState = globalThis as typeof globalThis & {
  __saasPricingSnapshot?: Promise<PricingCatalog>
}

export function pricingSnapshotPlugin(
  connectionString: string | undefined,
  providers: readonly string[],
): Plugin {
  let snapshot: PricingCatalog
  return {
    name: 'saas:pricing-snapshot',
    async config(_config, { command }) {
      if (command === 'build') {
        buildState.__saasPricingSnapshot ??= buildPricingSnapshot(connectionString, providers)
        snapshot = await buildState.__saasPricingSnapshot
      } else {
        snapshot = examplePricingCatalog(providers)
      }
      // 客户端与服务端共用的公开快照不含项目附加数据（详批开放数据，pricing-catalog.project.ts），浏览器产物里没有它
      const { project: _project, ...publicSnapshot } = snapshot
      return { define: { __PRICING_SNAPSHOT__: JSON.stringify(publicSnapshot) } }
    },
    // 项目附加数据只注入服务端环境（pricing-snapshot.server.ts）
    configEnvironment(name) {
      if (name === 'client') return
      return {
        define: {
          __PRICING_PROJECT_SNAPSHOT__:
            snapshot?.project === undefined ? 'undefined' : JSON.stringify(snapshot.project),
        },
      }
    },
    applyToEnvironment: (environment) => environment.name === 'ssr',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'pricing-snapshot.json',
        source: JSON.stringify(snapshot, null, 2),
      })
    },
  }
}
