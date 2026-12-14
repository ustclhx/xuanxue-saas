import { type Database, READING_KINDS } from '@xuanxue/db'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { PricingCatalog, PricingReadingEntry } from './pricing-data.ts'

// 审查第 3 轮：从定价页入口（路由加载器 → 服务端函数 → 缓存）验证，空共享缓存时
// 价格、购买状态、结构化数据与详批出自同一次目录读取，绝不一半实时、一半快照。
const state = vi.hoisted(() => ({
  load: (() => Promise.resolve({})) as (db: unknown) => Promise<unknown>,
  shared: null as unknown,
}))

vi.mock('@tanstack/react-start', () => ({
  createMiddleware: () => ({ server: () => ({}) }),
  createServerFn: () => {
    const builder = {
      middleware: () => builder,
      validator: () => builder,
      inputValidator: () => builder,
      handler: (handler: (...args: unknown[]) => unknown) => handler,
    }
    return builder
  },
}))
vi.mock('@tanstack/react-start/server', () => ({
  getRequest: () => new Request('https://arcanumber.com/pricing'),
}))
vi.mock('../../paraglide/runtime.js', async (original) => ({
  ...(await original<typeof import('../../paraglide/runtime.js')>()),
  getLocale: () => 'en',
}))
vi.mock('./pricing-snapshot.ts', async () => {
  const { examplePricingCatalog } = await import('../../../scripts/pricing-snapshot.ts')
  return { pricingSnapshot: examplePricingCatalog() }
})
vi.mock('./pricing-read.ts', () => ({ readPricingCatalog: (db: unknown) => state.load(db) }))
vi.mock('../../server/runtime.ts', () => ({
  getWebRuntime: () => ({
    // 支付已配置：实时目录的积分包可购买，快照的示例价不可购买
    config: {
      PAYMENT_MODE: 'test',
      STRIPE_SECRET_KEY: 'sk_test_fixture',
      STRIPE_WEBHOOK_SECRET: 'whsec_fixture',
    },
    publicDb: {} as Database,
    cache: { get: async () => state.shared, put: async () => {}, delete: async () => {} },
    background: { waitUntil: () => {} },
    ai: {
      available: true,
      value: { config: { AI_TEXT_EGRESS: 'direct', DEEPSEEK_API_KEY: 'test-key' } },
    },
  }),
}))

const readings: PricingReadingEntry[] = READING_KINDS.map((kind) => ({
  kind,
  enabled: !kind.startsWith('annual-'),
  credits: 30,
  modelKey: 'deepseek-flash',
  model: { provider: 'deepseek', providerModelId: 'deepseek-chat' },
}))

const live = {
  plans: [
    {
      id: 'plan-pack',
      key: 'credits-single',
      name: 'Pack A',
      type: 'credit_pack',
      credits: 60,
      creditExpiryDays: null,
      features: [],
    },
  ],
  prices: [
    {
      id: 'price-pack',
      planId: 'plan-pack',
      provider: 'stripe',
      currency: 'usd',
      amount: 599,
      interval: null,
      active: true,
      available: true,
    },
  ],
  readings,
} as unknown as PricingCatalog

/** 第一次目录查询按给定方式完成，之后的查询一律挂起（审查复现：第二条连接握手不完成） */
function firstQuery(first: () => Promise<PricingCatalog>) {
  const load = vi.fn<(db: unknown) => Promise<unknown>>()
  load.mockImplementationOnce(first).mockImplementation(() => new Promise(() => {}))
  state.load = load
  return load
}

/** 走一遍定价页：加载器拿数据，再按同一份数据生成 head（结构化数据） */
async function openPricingPage() {
  const { Route } = await import('../../routes/pricing.tsx')
  const loader = Route.options.loader
  const head = Route.options.head
  if (typeof loader !== 'function' || !head) throw new Error('pricing route is incomplete')
  const loaderData = (await loader({
    parentMatchPromise: Promise.resolve({ loaderData: { site: { id: 'west' } } }),
  } as unknown as Parameters<typeof loader>[0])) as {
    catalog: { prices: { id: string; amount: number }[] }
    readings: { kind: string }[]
  }
  const matches = [{ routeId: '__root__', loaderData: { appUrl: 'https://arcanumber.com' } }]
  const result = await head({ matches, loaderData } as unknown as Parameters<typeof head>[0])
  const offers = (result?.scripts ?? [])
    .map((script) => JSON.stringify(JSON.parse(String(script?.children))))
    .join('\n')
  return {
    priceIds: loaderData.catalog.prices.map((price) => price.id),
    readings: loaderData.readings.map((reading) => reading.kind),
    inStock: offers.includes('https://schema.org/InStock'),
    outOfStock: offers.includes('https://schema.org/OutOfStock'),
  }
}

// 全量测试负载下首次转换模块可能超过 5 秒：先预热，之后每个用例重新加载只需执行
beforeAll(async () => {
  await import('../../routes/pricing.tsx')
  await import('./pricing.server.ts')
}, 60_000)

afterEach(() => {
  vi.useRealTimers()
  vi.resetModules()
  vi.restoreAllMocks()
})

describe('定价页一次请求只读一次目录', () => {
  it('空共享缓存、第二次查询会挂起时，整页仍是同一份实时目录：价格、详批、结构化数据一致', async () => {
    const load = firstQuery(async () => live)
    const page = await openPricingPage()
    expect(load).toHaveBeenCalledTimes(1)
    expect(page.priceIds).toEqual(['price-pack'])
    expect(page.readings).toEqual(['numerology-full', 'tarot-spread', 'natal-full'])
    expect(page.inStock).toBe(true)
    expect(page.outOfStock).toBe(false)
  })

  it('同一实例并发打开两次定价页时合用同一个在途读取，两页都是实时目录', async () => {
    const load = firstQuery(() => new Promise((resolve) => setTimeout(() => resolve(live), 50)))
    const pages = await Promise.all([openPricingPage(), openPricingPage()])
    expect(load).toHaveBeenCalledTimes(1)
    for (const page of pages) {
      expect(page.priceIds).toEqual(['price-pack'])
      expect(page.readings).toHaveLength(3)
      expect(page.inStock).toBe(true)
    }
  })

  it('目录查询挂起到截止时间时整页都是快照：示例价、无详批、全部缺货，不混入实时数据', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
    const load = firstQuery(() => new Promise(() => {}))
    const { COLD_READ_TIMEOUT_MS } = await import('./pricing-cache.server.ts')
    const pending = openPricingPage()
    await vi.advanceTimersByTimeAsync(COLD_READ_TIMEOUT_MS)
    const page = await pending
    expect(load).toHaveBeenCalledTimes(1)
    expect(page.priceIds).not.toContain('price-pack')
    expect(page.priceIds.length).toBeGreaterThan(0)
    expect(page.readings).toEqual([])
    expect(page.inStock).toBe(false)
  })
})
