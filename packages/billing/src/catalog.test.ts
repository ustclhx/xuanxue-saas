import { type Database, plan, planPrice } from '@xuanxue/db'
import { DEFAULT_FREE_FEATURES } from '@xuanxue/entitlements'
import { SQL } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { seedCatalog, subscriptionModelGaps, syncCatalog } from './catalog.ts'
import {
  CatalogMappingConflictError,
  type PaymentProvider,
  type PlanSyncInput,
} from './provider.ts'

vi.mock('drizzle-orm', async (original) => ({
  ...(await original<typeof import('drizzle-orm')>()),
  eq: (column: { name: string }, value: unknown) => (row: Record<string, unknown>) =>
    row[column.name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())] === value,
  isNull: (column: { name: string }) => (row: Record<string, unknown>) => row[column.name] === null,
  and:
    (...filters: ((row: Record<string, unknown>) => boolean)[]) =>
    (row: Record<string, unknown>) =>
      filters.every((filter) => filter(row)),
}))

type Row = Record<string, unknown>
function memoryDb() {
  const plans: Row[] = []
  const prices: Row[] = []
  let inTransaction = false
  const rows = (table: unknown) => (table === plan ? plans : prices)
  const api = {
    async transaction(fn: (tx: unknown) => Promise<void>) {
      inTransaction = true
      try {
        await fn(api)
      } finally {
        inTransaction = false
      }
    },
    insert(table: unknown) {
      return {
        values(value: Row) {
          if (table === planPrice) {
            prices.push({ ...value })
            return Promise.resolve()
          }
          return {
            onConflictDoUpdate({ set }: { set: Row }) {
              return {
                async returning() {
                  let row = plans.find((p) => p.key === value.key)
                  if (row) {
                    // SQL 合并的实际行为由 catalog.postgres.test.ts 验证；这里只模拟 upsert。
                    const features =
                      set.features instanceof SQL
                        ? { ...(value.features as Row), models: (row.features as Row).models }
                        : set.features
                    Object.assign(row, set, { features })
                  } else {
                    row = { ...value, id: crypto.randomUUID() }
                    plans.push(row)
                  }
                  return [row]
                },
              }
            },
          }
        },
      }
    },
    select() {
      return {
        from(table: unknown) {
          return {
            async where(filter: (row: Row) => boolean) {
              return rows(table)
                .filter(filter)
                .map((r) => ({ ...r }))
            },
          }
        },
      }
    },
    update(table: unknown) {
      return {
        set(value: Row) {
          return {
            where(filter: (row: Row) => boolean) {
              return {
                async returning() {
                  const matched = rows(table).filter(filter)
                  for (const row of matched) Object.assign(row, value)
                  return matched
                },
              }
            },
          }
        },
      }
    },
  }
  return { db: api as unknown as Database, plans, prices, inTransaction: () => inTransaction }
}
function provider(id: 'stripe' | 'paypal', callback?: (input: PlanSyncInput) => void) {
  return {
    id,
    syncPlan: vi.fn(async (input: PlanSyncInput) => {
      callback?.(input)
      return { providerPriceId: input.providerPriceId ?? `${id}:${input.price.id}` }
    }),
  } as unknown as PaymentProvider
}

describe('offline catalog', () => {
  it('reuses immutable tuples across repeated seed and sync, excluding free and historical prices', async () => {
    const state = memoryDb()
    await seedCatalog(state.db)
    const free = state.plans.find((p) => p.key === 'free')
    expect(free?.features).toEqual(DEFAULT_FREE_FEATURES)
    // 积分包 Stripe USD/TWD/KRW/JPY + PayPal USD；订阅 plus/premium 只有 Stripe 月付四币种，PayPal 不建订阅价格（D3）
    expect(state.prices).toHaveLength(18)
    expect(
      state.prices
        .map((p) => `${p.provider}:${p.currency}:${p.amount}:${p.interval ?? 'once'}`)
        .sort(),
    ).toEqual([
      'paypal:USD:299:once',
      'paypal:USD:799:once',
      'stripe:JPY:1200:once',
      'stripe:JPY:1500:month',
      'stripe:JPY:450:once',
      'stripe:JPY:750:month',
      'stripe:KRW:11200:once',
      'stripe:KRW:14000:month',
      'stripe:KRW:4200:once',
      'stripe:KRW:7000:month',
      'stripe:TWD:16200:month',
      'stripe:TWD:26000:once',
      'stripe:TWD:32500:month',
      'stripe:TWD:9700:once',
      'stripe:USD:299:once',
      'stripe:USD:499:month',
      'stripe:USD:799:once',
      'stripe:USD:999:month',
    ])
    expect(
      state.prices.every((p) => !p.active && String(p.providerPriceId).startsWith('unsynced:')),
    ).toBe(true)
    const stripe = provider('stripe', () => expect(state.inTransaction()).toBe(false))
    const paypal = provider('paypal')
    await syncCatalog(state.db, [stripe, paypal])
    const before = structuredClone(state.prices)
    state.prices.push({
      ...before[0],
      id: crypto.randomUUID(),
      amount: 123,
      providerPriceId: 'old-immutable',
    })
    await seedCatalog(state.db)
    await syncCatalog(state.db, [stripe, paypal])
    expect(state.plans).toHaveLength(8)
    expect(state.prices.slice(0, 18)).toEqual(before)
    expect(state.prices).toHaveLength(19)
    // 调价后的旧金额行保留平台映射，只停止售卖
    expect(state.prices[18]).toMatchObject({ providerPriceId: 'old-immutable', active: false })
    for (const [adapter, perRun] of [
      [stripe, 16],
      [paypal, 2],
    ] as const) {
      const calls = vi.mocked(adapter.syncPlan).mock.calls
      expect(calls).toHaveLength(perRun * 2)
      expect(calls.every(([i]) => i.plan.key !== 'free' && i.price.active)).toBe(true)
      // Stripe 本地化积分包按 plan.key 选译名、按 credits 写说明，同步必须带上两者
      expect(calls.map(([i]) => [i.plan.key, i.plan.credits])).toContainEqual(['reading_five', 150])
      expect(
        calls
          .slice(perRun)
          .every(([i]) => i.providerPriceId && !i.providerPriceId.startsWith('unsynced:')),
      ).toBe(true)
      expect(calls[0]?.[0].idempotencyKey).toBe(calls[perRun]?.[0].idempotencyKey)
    }
    expect(vi.mocked(paypal.syncPlan).mock.calls.every(([i]) => i.price.currency === 'USD')).toBe(
      true,
    )
  })

  it('commits successful prices and keeps failed or unattempted mappings inactive for retry', async () => {
    const state = memoryDb()
    await seedCatalog(state.db)
    const stripe = provider('stripe')
    vi.mocked(stripe.syncPlan)
      .mockImplementationOnce(async (i) => ({ providerPriceId: `stripe:${i.price.id}` }))
      .mockRejectedValueOnce(new Error('platform failure'))
    await expect(syncCatalog(state.db, [stripe])).rejects.toThrow('platform failure')
    expect(state.prices.filter((p) => p.active)).toHaveLength(1)
    expect(
      state.prices
        .filter((p) => !p.active)
        .every((p) => String(p.providerPriceId).startsWith('unsynced:')),
    ).toBe(true)
    await seedCatalog(state.db)
    await syncCatalog(state.db, [stripe])
    expect(state.prices.filter((p) => p.active)).toHaveLength(16)
  })

  it('Stripe 已归档的价格：重跑保留原 Price ID、本地保持停用并提示（本地与远端都已停用后重跑）', async () => {
    const state = memoryDb()
    await seedCatalog(state.db)
    await syncCatalog(state.db, [provider('stripe')], () => {})
    const pack = state.prices.find((p) => p.provider === 'stripe' && p.interval === null)
    if (!pack) throw new Error('missing stripe pack price')
    const mapped = pack.providerPriceId
    pack.active = false
    const archived = {
      id: 'stripe',
      syncPlan: vi.fn(async (input: PlanSyncInput) => ({
        providerPriceId: input.providerPriceId ?? `stripe:${input.price.id}`,
        active: input.price.id !== pack.id,
      })),
    } as unknown as PaymentProvider
    const warnings: string[] = []
    await syncCatalog(state.db, [archived], (message) => warnings.push(message))
    expect(pack.providerPriceId).toBe(mapped)
    expect(pack.active).toBe(false)
    expect(warnings).toEqual([expect.stringContaining(`${mapped}`)])
    expect(warnings[0]).toContain('archived')
    // 其他远端可售的价格照常启用
    expect(state.prices.filter((p) => p.provider === 'stripe' && p.active)).toHaveLength(15)
  })

  it('本地还是占位、找回的远端价格已归档：写回原 Price ID、本地保持停用；本地在售的已归档价格改为停用', async () => {
    const state = memoryDb()
    await seedCatalog(state.db)
    const twd = state.prices.find((p) => p.provider === 'stripe' && p.currency === 'TWD')
    const usd = state.prices.find(
      (p) => p.provider === 'stripe' && p.currency === 'USD' && p.interval === null,
    )
    if (!twd || !usd) throw new Error('missing stripe prices')
    usd.providerPriceId = 'price_usd_sold'
    usd.active = true
    const archived = new Set([twd.id, usd.id])
    const stripe = {
      id: 'stripe',
      syncPlan: vi.fn(async (input: PlanSyncInput) => ({
        providerPriceId: input.providerPriceId ?? `stripe:${input.price.id}`,
        active: !archived.has(input.price.id),
      })),
    } as unknown as PaymentProvider
    const warnings: string[] = []
    await syncCatalog(state.db, [stripe], (message) => warnings.push(message))
    expect(twd).toMatchObject({ providerPriceId: `stripe:${twd.id}`, active: false })
    expect(usd).toMatchObject({ providerPriceId: 'price_usd_sold', active: false })
    expect(warnings).toHaveLength(2)
  })

  it('规范价格已归档且变体异常：先完成本地停用与提示，再抛出变体异常', async () => {
    const state = memoryDb()
    await seedCatalog(state.db)
    await syncCatalog(state.db, [provider('stripe')], () => {})
    const pack = state.prices.find(
      (p) => p.provider === 'stripe' && p.currency === 'USD' && p.interval === null,
    )
    if (!pack?.active) throw new Error('missing active stripe USD pack price')
    const mapped = pack.providerPriceId
    const events: string[] = []
    const stripe = {
      id: 'stripe',
      syncPlan: vi.fn(async (input: PlanSyncInput) => ({
        providerPriceId: input.providerPriceId ?? `stripe:${input.price.id}`,
        active: input.price.id !== pack.id,
        ...(input.price.id === pack.id
          ? {
              completeVariants: async () => {
                events.push(`variants:${pack.active}`)
                throw new Error('Localized Stripe price does not match the canonical price')
              },
            }
          : {}),
      })),
    } as unknown as PaymentProvider
    await expect(
      syncCatalog(state.db, [stripe], (message) => events.push(`warn:${message}`)),
    ).rejects.toThrow('Localized Stripe price')
    expect(pack).toMatchObject({ providerPriceId: mapped, active: false })
    expect(events).toEqual([expect.stringMatching(/^warn:.*archived/), 'variants:false'])
  })

  it('变体同步的提示交给执行人', async () => {
    const state = memoryDb()
    await seedCatalog(state.db)
    const stripe = {
      id: 'stripe',
      syncPlan: vi.fn(async (input: PlanSyncInput) => ({
        providerPriceId: input.providerPriceId ?? `stripe:${input.price.id}`,
        active: true,
        completeVariants: async () => [`variant note ${input.price.id}`],
      })),
    } as unknown as PaymentProvider
    const warnings: string[] = []
    await syncCatalog(state.db, [stripe], (message) => warnings.push(message))
    expect(warnings).toHaveLength(16)
    expect(state.prices.filter((p) => p.provider === 'stripe' && p.active)).toHaveLength(16)
  })

  it('候选冲突：补上目录项后原样抛出，这一项不回写、保持停用', async () => {
    const state = memoryDb()
    await seedCatalog(state.db)
    const stripe = provider('stripe')
    vi.mocked(stripe.syncPlan).mockRejectedValueOnce(
      new CatalogMappingConflictError({
        provider: 'stripe',
        planPriceId: 'local-price',
        container: 'xuanxue_plan_x',
        candidates: ['price_a', 'price_b'],
      }),
    )
    const error = await syncCatalog(state.db, [stripe]).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(CatalogMappingConflictError)
    expect((error as CatalogMappingConflictError).catalogItem).toMatch(
      /^\w+ (month|one-time) [A-Z]{3} \d+$/,
    )
    expect((error as CatalogMappingConflictError).instructions()[0]).toContain('price_a, price_b')
    expect(state.prices.every((p) => !p.active)).toBe(true)
  })

  it('propagates immutable remote mismatch without recreating or rewriting the mapping', async () => {
    const state = memoryDb()
    await seedCatalog(state.db)
    const stripe = provider('stripe')
    await syncCatalog(state.db, [stripe])
    const before = structuredClone(state.prices)
    vi.mocked(stripe.syncPlan).mockRejectedValueOnce(new Error('Immutable price mismatch'))
    await expect(syncCatalog(state.db, [stripe])).rejects.toThrow('Immutable price mismatch')
    expect(state.prices).toEqual(before)
    expect(vi.mocked(stripe.syncPlan).mock.lastCall?.[0].providerPriceId).toBe(
      before[0]?.providerPriceId,
    )
  })

  it('refuses to activate subscription prices until paid plans cover every free-tier model', async () => {
    const state = memoryDb()
    await seedCatalog(state.db)
    const grant = (key: string, models: string[]) => {
      const row = state.plans.find((p) => p.key === key)
      if (!row) throw new Error(`Missing ${key}`)
      row.features = { ...(row.features as object), models }
    }
    grant('free', ['chat-basic', 'chat-lite'])
    grant('plus', ['chat-basic'])
    grant('premium', ['*'])
    expect(subscriptionModelGaps(state.plans as never)).toEqual([
      { key: 'plus', missing: ['chat-lite'] },
      { key: 'premium', missing: [] },
    ])
    const stripe = provider('stripe')
    await expect(syncCatalog(state.db, [stripe])).rejects.toThrow(
      'Subscription plan plus must be granted every free-tier model before activation (missing: chat-lite)',
    )
    // 积分包排在订阅之前已同步；订阅价格没有发起任何平台调用、保持未同步
    const calls = vi.mocked(stripe.syncPlan).mock.calls
    expect(calls.every(([i]) => i.plan.type === 'credit_pack')).toBe(true)
    expect(state.prices.filter((p) => p.interval !== null).every((p) => !p.active)).toBe(true)
    grant('plus', ['chat-lite', 'chat-basic', 'chat-pro'])
    expect(subscriptionModelGaps(state.plans as never).every((gap) => !gap.missing.length)).toBe(
      true,
    )
    await syncCatalog(state.db, [stripe])
    expect(state.prices.filter((p) => p.interval === 'month').every((p) => p.active)).toBe(true)
  })
})
