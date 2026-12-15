import { enabledCurrency } from '@xuanxue/billing/currency'
import { type Database, plan, planPrice } from '@xuanxue/db'
import { asc, desc, eq } from 'drizzle-orm'
import { readProjectPricingData } from './pricing-catalog.project.ts'
import type { PricingCatalog } from './pricing-data.ts'

/** 读库截止：超时的读取结果作废（不进内存、不写共享缓存），确认写的等待时间据此计算（pricing-cache.server.ts）。 */
export const PRICING_READ_TIMEOUT_MS = 3000

/** 目录读取所在的只读事务：套餐、价格与项目附加数据出自同一个数据库快照。 */
export type PricingReader = Parameters<Parameters<Database['transaction']>[0]>[0]

/**
 * 公开展示的价格：有效价格，以及从未同步到支付商的种子价格（支付尚未开通时用于展示金额，标记为
 * 不可购买，且同一套餐/支付商/周期已有有效价格时不返回）。同步后被替换停用的旧价格不返回。
 * 支付可用性由每次请求的运行时配置决定。
 * 在可重复读的只读事务里读：套餐、价格与项目附加数据（详批开放数据）看到同一个快照，不会拼出半新半旧的目录。
 * 调用方须传不经查询缓存的连接（业务库 `runtime.db`）：共享缓存按读库开始时间比较新旧（pricing-cache.server.ts）。
 * `started` 在拿到连接、开启只读事务之后、第一条查询之前调用：可重复读的快照在第一条查询时确定，
 * 这是应用侧能记到的最贴近快照的时刻；连接握手、排队的等待不算进去。它仍是近似：记时与快照之间还有一次往返。
 */
export async function readPricingCatalog(
  db: Database,
  started?: () => void,
): Promise<PricingCatalog> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      db.transaction(
        (tx) => {
          started?.()
          return read(tx)
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Pricing database timeout')),
          PRICING_READ_TIMEOUT_MS,
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function read(tx: PricingReader): Promise<PricingCatalog> {
  const plans = await tx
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
    .orderBy(asc(plan.sort))
  // 停用的种子价格也要读出（下方按规则只保留未同步的那部分用于展示）
  const prices = await tx
    .select()
    .from(planPrice)
    .orderBy(desc(planPrice.createdAt), desc(planPrice.id))
  const project = await readProjectPricingData(tx)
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
    ...(project === undefined ? {} : { project }),
  }
}
