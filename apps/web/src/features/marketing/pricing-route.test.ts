import { type Database, READING_KINDS } from '@xuanxue/db'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { PricingCatalog, PricingReadingEntry } from './pricing-data.ts'

// 从定价页入口（路由加载器 → 服务端函数 → 缓存）验证：价格、购买状态、结构化数据与详批出自同一次目录读取，
// 访客请求不等数据库；目录未确认（空共享缓存的构建快照、旧版本写入的缺项目附加数据的目录）时不输出套餐报价。
const state = vi.hoisted(() => ({
  load: (() => Promise.resolve({})) as (db: unknown) => Promise<unknown>,
  shared: null as unknown,
}))

vi.mock('@tanstack/react-start', () => ({
  createMiddleware: () => {
    const middleware = { server: () => middleware, client: () => middleware }
    return middleware
  },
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
    db: {} as Database,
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
  project: { readings },
} as unknown as PricingCatalog

/** 目录查询一律挂起：访客请求若等待它，用例就会超时 */
function hangingLoad() {
  const load = vi.fn<(db: unknown) => Promise<unknown>>(() => new Promise(() => {}))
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
    pricing: {
      catalog: { prices: { id: string; amount: number }[] }
      readings: { kind: string }[]
      snapshot?: true
    }
  }
  const matches = [{ routeId: '__root__', loaderData: { appUrl: 'https://arcanumber.com' } }]
  const result = await head({ matches, loaderData } as unknown as Parameters<typeof head>[0])
  const offers = (result?.scripts ?? [])
    .map((script) => JSON.stringify(JSON.parse(String(script?.children))))
    .join('\n')
  return {
    snapshot: loaderData.pricing.snapshot === true,
    priceIds: loaderData.pricing.catalog.prices.map((price) => price.id),
    readings: loaderData.pricing.readings.map((reading) => reading.kind),
    offers: offers.includes('"@type":"Offer"'),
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
  state.shared = null
  vi.resetModules()
  vi.restoreAllMocks()
})

describe('定价页一次请求只读一次目录', () => {
  it('共享缓存有正式目录时，整页是同一份目录：价格、详批、结构化数据一致，不等数据库', async () => {
    const load = hangingLoad()
    state.shared = { catalog: live, fetchedAt: Date.now() }
    const page = await openPricingPage()
    expect(load).not.toHaveBeenCalled()
    expect(page.snapshot).toBe(false)
    expect(page.priceIds).toEqual(['price-pack'])
    expect(page.readings).toEqual(['numerology-full', 'tarot-spread', 'natal-full'])
    expect(page.inStock).toBe(true)
    expect(page.outOfStock).toBe(false)
  })

  it('空共享缓存时不等数据库，整页按快照返回未确认：示例价、无详批、不输出套餐报价', async () => {
    hangingLoad()
    const page = await openPricingPage()
    expect(page.snapshot).toBe(true)
    expect(page.priceIds).not.toContain('price-pack')
    expect(page.priceIds.length).toBeGreaterThan(0)
    expect(page.readings).toEqual([])
    expect(page.offers).toBe(false)
    expect(page.outOfStock).toBe(false)
  })

  it('共享缓存里的目录缺项目附加数据（旧版本写入）时按未确认处理，不宣称缺货', async () => {
    hangingLoad()
    const { project: _project, ...legacy } = live
    state.shared = { catalog: legacy, fetchedAt: Date.now() }
    const page = await openPricingPage()
    expect(page.snapshot).toBe(true)
    expect(page.readings).toEqual([])
    expect(page.offers).toBe(false)
    expect(page.outOfStock).toBe(false)
  })
})
