import { env } from 'cloudflare:workers'
import { createDb, plan, planPrice } from '@xuanxue/db'
import { DEFAULT_FREE_FEATURES } from '@xuanxue/entitlements'
import { newId } from '@xuanxue/shared'
import { eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { createPricingCache } from '../src/features/marketing/pricing-cache.server.ts'
import { readPricingCatalog } from '../src/features/marketing/pricing-read.ts'
import { adminCache } from './admin-test-resources.ts'

describe('公开套餐数据库读取', () => {
  it('读取 plan / plan_price，排除失效套餐和价格，缓存到期反映实际价格变更', async () => {
    const db = createDb(env.HYPERDRIVE)
    const refusedDb = createDb(env.HYPERDRIVE_REFUSED)
    const planId = newId()
    const priceId = newId()
    const inactivePlanId = newId()
    try {
      await db.insert(plan).values([
        {
          id: planId,
          key: `pricing-test-${planId}`,
          name: 'Pricing test',
          type: 'subscription',
          credits: 1234,
          features: DEFAULT_FREE_FEATURES,
        },
        {
          id: inactivePlanId,
          key: `pricing-test-${inactivePlanId}`,
          name: 'Hidden plan',
          type: 'subscription',
          credits: 0,
          features: DEFAULT_FREE_FEATURES,
          active: false,
        },
      ])
      await db.insert(planPrice).values([
        {
          id: priceId,
          planId,
          provider: 'stripe',
          providerPriceId: `price_${priceId}`,
          interval: 'month',
          amount: 1900,
          currency: 'USD',
        },
        {
          planId,
          provider: 'stripe',
          providerPriceId: `old_${priceId}`,
          interval: 'month',
          amount: 900,
          currency: 'USD',
          active: false,
        },
        {
          planId: inactivePlanId,
          provider: 'stripe',
          providerPriceId: `hidden_${priceId}`,
          interval: 'month',
          amount: 500,
          currency: 'USD',
        },
      ])
      const snapshot = await readPricingCatalog(db)
      expect(snapshot.plans.find((p) => p.id === planId)?.credits).toBe(1234)
      expect(snapshot.plans.some((p) => p.id === inactivePlanId)).toBe(false)
      expect(snapshot.prices.filter((p) => p.planId === planId)).toMatchObject([
        { id: priceId, amount: 1900 },
      ])
      expect(snapshot.prices.some((p) => p.planId === inactivePlanId)).toBe(false)
      // 从未同步的种子价格（支付未开通）用于展示金额，但不可购买
      const seedPlanId = newId()
      await db.insert(plan).values({
        id: seedPlanId,
        key: `pricing-test-${seedPlanId}`,
        name: 'Seed pack',
        type: 'credit_pack',
        credits: 100,
        features: DEFAULT_FREE_FEATURES,
      })
      await db.insert(planPrice).values({
        planId: seedPlanId,
        provider: 'stripe',
        providerPriceId: `unsynced:stripe:${seedPlanId}`,
        interval: null,
        amount: 99,
        currency: 'USD',
        active: false,
      })
      const seeded = await readPricingCatalog(db)
      expect(seeded.prices.filter((p) => p.planId === seedPlanId)).toMatchObject([
        { amount: 99, available: false },
      ])
      await db.delete(planPrice).where(eq(planPrice.planId, seedPlanId))
      await db.delete(plan).where(eq(plan.id, seedPlanId))
      let now = 1000
      const cached = createPricingCache(() => now)
      const tasks: Promise<unknown>[] = []
      const runtime = {
        cache: adminCache,
        publicDb: db,
        background: { waitUntil: (task: Promise<unknown>) => tasks.push(task) },
      }
      const amount = async () =>
        (await cached.read(runtime, snapshot)).prices.find((p) => p.id === priceId)?.amount
      expect(await amount()).toBe(1900)
      await Promise.all(tasks)
      await db.update(planPrice).set({ amount: 2900 }).where(eq(planPrice.id, priceId))
      now += 300_000
      expect(await amount()).toBe(1900)
      await Promise.all(tasks)
      expect(await amount()).toBe(2900)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      now += 300_000
      runtime.publicDb = refusedDb
      expect(await amount()).toBe(2900)
      await Promise.all(tasks)
      expect(await amount()).toBe(2900)
      warn.mockRestore()
    } finally {
      await db.delete(planPrice).where(eq(planPrice.planId, planId))
      await db.delete(planPrice).where(eq(planPrice.planId, inactivePlanId))
      await db.delete(plan).where(eq(plan.id, planId))
      await db.delete(plan).where(eq(plan.id, inactivePlanId))
      await db.$client.end()
      await refusedDb.$client.end()
    }
  })
})
