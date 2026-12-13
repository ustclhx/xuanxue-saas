import { enabledCurrency } from '@xuanxue/billing/currency'
import { type Database, dbSettingStore, plan, planPrice } from '@xuanxue/db'
import { asc, desc, eq } from 'drizzle-orm'
import { readReadingCatalog } from '../readings/availability.ts'
import type { PricingCatalog } from './pricing-data.ts'

/**
 * 公开展示的价格：有效价格，以及从未同步到支付商的种子价格（支付尚未开通时用于展示金额，标记为
 * 不可购买，且同一套餐/支付商/周期已有有效价格时不返回）。同步后被替换停用的旧价格不返回。
 * 支付可用性由每次请求的运行时配置决定。
 */
export async function readPricingCatalog(db: Database): Promise<PricingCatalog> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Pricing database timeout')), 3000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }

  async function read(): Promise<PricingCatalog> {
    const [plans, prices, readings] = await Promise.all([
      db
        .select({
          id: plan.id,
          key: plan.key,
          name: plan.name,
          type: plan.type,
          credits: plan.credits,
          creditExpiryDays: plan.creditExpiryDays,
          features: plan.features,
        })
        .from(plan)
        .where(eq(plan.active, true))
        .orderBy(asc(plan.sort)),
      // 停用的种子价格也要读出（下方按规则只保留未同步的那部分用于展示）
      db.select().from(planPrice).orderBy(desc(planPrice.createdAt), desc(planPrice.id)),
      // 详批价格与开放状态随同一份公开目录缓存，定价页访客请求不再单独查设置与模型
      readReadingCatalog({ store: dbSettingStore(db) }, db),
    ])
    return {
      plans,
      prices: prices
        .filter((price) => plans.some((plan) => plan.id === price.planId))
        .filter(
          (price) =>
            price.active ||
            (price.providerPriceId.startsWith('unsynced:') &&
              !prices.some(
                (other) =>
                  other.active &&
                  other.planId === price.planId &&
                  other.provider === price.provider &&
                  other.interval === price.interval,
              )),
        )
        .map(({ providerPriceId, createdAt: _createdAt, updatedAt: _updatedAt, ...price }) => ({
          ...price,
          available:
            price.active &&
            Boolean(providerPriceId) &&
            !providerPriceId.startsWith('unsynced:') &&
            enabledCurrency(price.currency) !== null,
        })),
      readings,
    }
  }
}
