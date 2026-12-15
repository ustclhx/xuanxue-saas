import type { TextModelEnv } from '@xuanxue/ai'
import { type Database, READING_KINDS } from '@xuanxue/db'
import type { KeyValueStore } from '@xuanxue/platform'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { WebRuntime } from '../../server/runtime.ts'
import type { PricingReadingEntry } from './pricing-data.ts'

// 玄学自有的详批价格（定价页「可解锁的详批」与积分包是否出售）作为项目附加数据（project）并入模板的公开定价缓存：
// 访客请求只读内存 → 共享缓存，不等数据库；都没有时用构建快照并标记 snapshot（未确认，页面先显示加载态再快重读）。
// 每个用例重新加载模块，内存缓存互不影响。
vi.mock('./pricing-snapshot.ts', async () => {
  const { examplePricingCatalog } = await import('../../../scripts/pricing-snapshot.ts')
  return { pricingSnapshot: examplePricingCatalog() }
})

const READY_ENV: TextModelEnv = { AI_TEXT_EGRESS: 'direct', DEEPSEEK_API_KEY: 'test-key' }

/** 所有查询都挂起的数据库：只要被等待，用例就会超时 */
function hangingDb() {
  const touched = vi.fn()
  const chain: unknown = new Proxy(() => {}, {
    get(_target, property) {
      touched(property)
      // 被 await 时永远不 resolve
      if (property === 'then') return () => {}
      return chain
    },
    apply: () => chain,
  })
  return { db: chain as Database, touched }
}

const entries: PricingReadingEntry[] = READING_KINDS.map((kind) => ({
  kind,
  // 年度详批与生产一致保持关闭，验证关闭的详批不列出
  enabled: !kind.startsWith('annual-'),
  credits: 30,
  modelKey: 'deepseek-flash',
  model: { provider: 'deepseek', providerModelId: 'deepseek-chat' },
}))

const project = { readings: entries }

function runtime(shared: unknown, env: TextModelEnv | null = READY_ENV) {
  const { db, touched } = hangingDb()
  const put = vi.fn()
  const cache: KeyValueStore = {
    get: vi.fn().mockResolvedValue(shared),
    put,
    delete: vi.fn(),
  }
  const waitUntil = vi.fn<(task: Promise<unknown>) => void>()
  return {
    runtime: {
      cache,
      db,
      background: { waitUntil },
      ai: env
        ? { available: true as const, value: { config: env } as never }
        : { available: false as const },
      config: { PAYMENT_MODE: 'test' } as WebRuntime['config'],
    },
    touched,
    put,
    waitUntil,
  }
}

// 全量测试负载下首次转换模块可能超过 5 秒：先预热，之后每个用例重新加载只需执行
beforeAll(async () => {
  await import('./pricing.server.ts')
}, 60_000)

afterEach(() => {
  vi.useRealTimers()
  vi.resetModules()
  vi.restoreAllMocks()
})

describe('定价页的详批价格走公开定价缓存', () => {
  it('没有缓存时不等数据库，立即按快照返回未确认（snapshot），详批为空，并转后台刷新', async () => {
    const { readMarketingPricingPage } = await import('./pricing.server.ts')
    const { runtime: rt, waitUntil } = runtime(null)
    const result = await readMarketingPricingPage(rt, 'west', 'en')
    expect(result.snapshot).toBe(true)
    expect(result.catalog.snapshot).toBe(true)
    expect(result.readings).toEqual([])
    expect(waitUntil).toHaveBeenCalledTimes(1)
  })

  it('快重读（cachedOnly）只查缓存，不调度读库', async () => {
    const { readMarketingPricingPage } = await import('./pricing.server.ts')
    const { runtime: rt, waitUntil, touched } = runtime(null)
    const result = await readMarketingPricingPage(rt, 'west', 'en', { cachedOnly: true })
    expect(result.snapshot).toBe(true)
    expect(waitUntil).not.toHaveBeenCalled()
    expect(touched).not.toHaveBeenCalled()
  })

  it('共享缓存命中时数据库挂起也不等待，详批按缓存列出', async () => {
    const { readMarketingPricingPage } = await import('./pricing.server.ts')
    const { runtime: rt, touched } = runtime({
      catalog: { plans: [], prices: [], project },
      fetchedAt: Date.now(),
    })
    const result = await readMarketingPricingPage(rt, 'west', 'en')
    expect(result).not.toHaveProperty('snapshot')
    expect(result.catalog).not.toHaveProperty('snapshot')
    expect(result.readings.map((reading) => reading.kind)).toEqual([
      'numerology-full',
      'tarot-spread',
      'natal-full',
    ])
    expect(result.readings.every((reading) => reading.credits === 30)).toBe(true)
    // 东方站韩语从同一份目录判定，不另查库
    const ko = await readMarketingPricingPage(rt, 'east', 'ko')
    expect(ko.readings.map((reading) => reading.kind)).toEqual([
      'saju-full',
      'saju-compat',
      'tarot-spread',
    ])
    expect(touched).not.toHaveBeenCalled()
  })

  it.each([
    ['写入不到 5 分钟', 0],
    ['写入超过 5 分钟', 6 * 60_000],
  ])(
    '共享缓存里是旧版本写入、没有项目附加数据、%s的目录：按未确认返回，后台刷新只调度一次',
    async (_label, age) => {
      const { readMarketingPricingPage } = await import('./pricing.server.ts')
      const { runtime: rt, waitUntil } = runtime({
        catalog: { plans: [], prices: [] },
        fetchedAt: Date.now() - age,
      })
      const first = await readMarketingPricingPage(rt, 'west', 'en')
      expect(first.snapshot).toBe(true)
      expect(first.readings).toEqual([])
      await readMarketingPricingPage(rt, 'west', 'en')
      await readMarketingPricingPage(rt, 'west', 'en', { cachedOnly: true })
      // 缺附加数据与到期共用同一个刷新：挂起的读库期间不再另起
      expect(waitUntil).toHaveBeenCalledTimes(1)
    },
  )

  it('补齐附加数据的刷新失败后，同一实例至少隔 60 秒才再查库', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const load = vi.fn().mockRejectedValue(new Error('database unavailable'))
    vi.doMock('./pricing-read.ts', () => ({ readPricingCatalog: load }))
    const { readMarketingPricingPage } = await import('./pricing.server.ts')
    const { runtime: rt, waitUntil } = runtime({
      catalog: { plans: [], prices: [] },
      fetchedAt: Date.now(),
    })
    await readMarketingPricingPage(rt, 'west', 'en')
    await Promise.all(waitUntil.mock.calls.map(([task]) => task))
    await readMarketingPricingPage(rt, 'west', 'en')
    expect(load).toHaveBeenCalledTimes(1)
    expect(waitUntil).toHaveBeenCalledTimes(1)
    vi.doUnmock('./pricing-read.ts')
  })

  it('读库成功但被时间戳更新的旧版目录（缺附加数据）挡住：退避期内多次普通读取只查库一次', async () => {
    vi.useFakeTimers()
    const load = vi.fn().mockResolvedValue({ plans: [], prices: [], project })
    vi.doMock('./pricing-read.ts', () => ({ readPricingCatalog: load }))
    const { readMarketingPricingPage } = await import('./pricing.server.ts')
    // 旧版实例稍晚读库（或时钟略快）：共享缓存里缺附加数据的目录读库时间领先 5 秒
    const { runtime: rt, waitUntil } = runtime({
      catalog: { plans: [], prices: [] },
      fetchedAt: Date.now() + 5_000,
    })
    for (let i = 0; i < 4; i++) {
      const page = await readMarketingPricingPage(rt, 'west', 'en')
      expect(page.snapshot).toBe(true)
      await Promise.all(waitUntil.mock.calls.map(([task]) => task))
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(load).toHaveBeenCalledTimes(1)
    // 退避期满后普通读取才再查库
    await vi.advanceTimersByTimeAsync(60_000)
    await readMarketingPricingPage(rt, 'west', 'en')
    expect(load).toHaveBeenCalledTimes(2)
    vi.doUnmock('./pricing-read.ts')
  })

  it('本实例手上是缺附加数据的旧目录时，快重读继续查共享缓存：另一实例补齐后恢复正式价格与购买入口', async () => {
    const { readMarketingPricingPage } = await import('./pricing.server.ts')
    const price = {
      id: 'price-pack',
      planId: 'plan-pack',
      provider: 'stripe' as const,
      currency: 'usd',
      amount: 599,
      interval: null,
      active: true,
      available: true,
    }
    const plan = {
      id: 'plan-pack',
      key: 'credits-single',
      name: 'Pack A',
      type: 'credits' as const,
      credits: 60,
      creditExpiryDays: null,
      features: [],
    }
    const legacy = { catalog: { plans: [plan], prices: [price] }, fetchedAt: Date.now() }
    const { runtime: rt, touched } = runtime(legacy)
    // 支付已配置：正式目录的积分包可以购买
    rt.config = {
      PAYMENT_MODE: 'test',
      STRIPE_SECRET_KEY: 'sk_test_fixture',
      STRIPE_WEBHOOK_SECRET: 'whsec_fixture',
    } as WebRuntime['config']
    const first = await readMarketingPricingPage(rt, 'west', 'en', { cachedOnly: true })
    expect(first.snapshot).toBe(true)
    expect(first.readings).toEqual([])
    // 另一实例写好了带附加数据的目录
    vi.mocked(rt.cache.get).mockResolvedValue({
      catalog: { plans: [plan], prices: [price], project },
      fetchedAt: Date.now() + 1,
    })
    const second = await readMarketingPricingPage(rt, 'west', 'en', { cachedOnly: true })
    expect(second).not.toHaveProperty('snapshot')
    expect(second.catalog).not.toHaveProperty('snapshot')
    expect(second.readings.map((reading) => reading.kind)).toEqual([
      'numerology-full',
      'tarot-spread',
      'natal-full',
    ])
    expect(second.catalog.prices).toMatchObject([{ id: 'price-pack', available: true }])
    // 快重读只查缓存
    expect(touched).not.toHaveBeenCalled()
  })

  it('AI 配置按当前请求判定，不进缓存', async () => {
    const { readMarketingPricingPage } = await import('./pricing.server.ts')
    const shared = { catalog: { plans: [], prices: [], project }, fetchedAt: Date.now() }
    const result = await readMarketingPricingPage(runtime(shared, null).runtime, 'west', 'en')
    expect(result.readings).toEqual([])
    expect(result).not.toHaveProperty('snapshot')
  })

  it('后台刷新写入共享缓存的只有套餐、价格与项目附加数据，不含任何用户或会话数据', async () => {
    const { createPricingCache } = await import('./pricing-cache.server.ts')
    const cache = createPricingCache()
    const { runtime: rt, put } = runtime(null)
    await cache.refresh(rt.cache, async () => ({ plans: [], prices: [], project }))
    const stored = JSON.parse(put.mock.calls[0]?.[1] as string)
    expect(Object.keys(stored)).toEqual(['catalog', 'fetchedAt'])
    expect(Object.keys(stored.catalog)).toEqual(['plans', 'prices', 'project'])
  })

  it('登录与未登录访客拿到同一份公开定价，下发浏览器的数据不含详批原始设置', async () => {
    const { readMarketingPricing, readMarketingPricingPage } = await import('./pricing.server.ts')
    const shared = { catalog: { plans: [], prices: [], project }, fetchedAt: Date.now() }
    // 公开定价读取不接收请求与会话：两次请求（一次带登录 Cookie 的页面、一次访客）只靠运行时取数
    const first = await readMarketingPricing(runtime(shared).runtime)
    const second = await readMarketingPricing(runtime(shared).runtime)
    expect(first).toEqual(second)
    expect(first).not.toHaveProperty('project')
    expect(JSON.stringify(first)).not.toContain('deepseek')
    const page = await readMarketingPricingPage(runtime(shared).runtime, 'west', 'en')
    expect(page.catalog).not.toHaveProperty('project')
    expect(JSON.stringify(page)).not.toContain('deepseek-chat')
  })

  it('pricing.server.ts 与公开定价函数不读取会话', async () => {
    const { readFileSync } = await import('node:fs')
    for (const file of [
      './pricing.server.ts',
      './pricing.functions.ts',
      './pricing-cache.server.ts',
    ])
      expect(readFileSync(new URL(file, import.meta.url), 'utf8')).not.toMatch(
        /getSession|withAccountUser|withWorkspace|auth\.api|cookie/i,
      )
  })
})
