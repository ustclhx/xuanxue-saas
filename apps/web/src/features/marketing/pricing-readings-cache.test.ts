import type { TextModelEnv } from '@xuanxue/ai'
import { type Database, READING_KINDS } from '@xuanxue/db'
import type { KeyValueStore } from '@xuanxue/platform'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { WebRuntime } from '../../server/runtime.ts'
import type { PricingReadingEntry } from './pricing-data.ts'

// 玄学自有的详批价格（定价页「可解锁的详批」与积分包是否出售）并入模板 #741 的公开定价缓存：
// 访客请求读内存 → 共享缓存；两者都没有时限时实时读取（约 1.5 秒），超时才用构建快照。
// 内存或共享缓存命中时不等数据库。每个用例重新加载模块，内存缓存互不影响。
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
      publicDb: db,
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

/** 只看定价页结果里的详批部分 */
function pageReadings(read: typeof import('./pricing.server.ts').readMarketingPricingPage) {
  return async (...args: Parameters<typeof read>) => (await read(...args)).readings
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

/** 在数据库挂起时读取：推进到实时读取截止时间，返回结果与所用时间 */
async function withinColdDeadline<T>(read: () => Promise<T>) {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { COLD_READ_TIMEOUT_MS } = await import('./pricing-cache.server.ts')
  let settled = false
  const result = read().finally(() => {
    settled = true
  })
  await vi.advanceTimersByTimeAsync(COLD_READ_TIMEOUT_MS - 1)
  expect(settled).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(settled).toBe(true)
  return result
}

describe('定价页的详批价格走公开定价缓存', () => {
  it('数据库挂起且没有缓存时等到实时读取截止（约 1.5 秒）即返回快照（按未开放处理），并转后台刷新', async () => {
    const readMarketingReadingPricing = pageReadings(
      (await import('./pricing.server.ts')).readMarketingPricingPage,
    )
    const { runtime: rt, waitUntil } = runtime(null)
    const result = await withinColdDeadline(() => readMarketingReadingPricing(rt, 'west', 'en'))
    expect(result).toEqual([])
    expect(waitUntil).toHaveBeenCalledTimes(1)
  })

  it('共享缓存为空、数据库正常时，首个响应就是真实目录（详批开放、积分包有货），并写回共享缓存', async () => {
    const live = {
      plans: [
        {
          id: 'plan-pack',
          key: 'credits-single',
          name: 'Pack A',
          type: 'credits' as const,
          credits: 60,
          creditExpiryDays: null,
          features: [],
        },
      ],
      prices: [
        {
          id: 'price-pack',
          planId: 'plan-pack',
          provider: 'stripe' as const,
          currency: 'usd',
          amount: 599,
          interval: null,
          active: true,
          available: true,
        },
      ],
      readings: entries,
    }
    const load = vi.fn().mockResolvedValue(live)
    vi.doMock('./pricing-read.ts', () => ({ readPricingCatalog: load }))
    const { readMarketingPricing, readMarketingPricingPage } = await import('./pricing.server.ts')
    const readMarketingReadingPricing = pageReadings(readMarketingPricingPage)
    const { runtime: rt, put, waitUntil } = runtime(null)
    const readings = await readMarketingReadingPricing(rt, 'west', 'en')
    expect(readings.map((reading) => reading.kind)).toEqual([
      'numerology-full',
      'tarot-spread',
      'natal-full',
    ])
    const pricing = await readMarketingPricing(rt)
    expect(pricing.plans.map((plan) => plan.id)).toEqual(['plan-pack'])
    expect(pricing.prices.map((price) => [price.id, price.amount])).toEqual([['price-pack', 599]])
    // 第二个请求走内存，不再查库
    expect(load).toHaveBeenCalledTimes(1)
    await Promise.all(waitUntil.mock.calls.map(([task]) => task))
    expect(JSON.parse(put.mock.calls[0]?.[1] as string).catalog).toEqual(live)
    vi.doUnmock('./pricing-read.ts')
  })

  it('共享缓存命中时数据库挂起也不等待', async () => {
    vi.useFakeTimers()
    const readMarketingReadingPricing = pageReadings(
      (await import('./pricing.server.ts')).readMarketingPricingPage,
    )
    const { runtime: rt, touched } = runtime({
      catalog: { plans: [], prices: [], readings: entries },
      fetchedAt: Date.now(),
    })
    const result = await readMarketingReadingPricing(rt, 'west', 'en')
    expect(result).toHaveLength(3)
    expect(touched).not.toHaveBeenCalled()
  })

  it('实时读取超时时用构建快照里的详批数据，与缓存命中时内容一致', async () => {
    vi.doMock('./pricing-snapshot.server.ts', async () => {
      const { examplePricingCatalog } = await import('../../../scripts/pricing-snapshot.ts')
      return { serverPricingSnapshot: { ...examplePricingCatalog(), readings: entries } }
    })
    const readMarketingReadingPricing = pageReadings(
      (await import('./pricing.server.ts')).readMarketingPricingPage,
    )
    const cold = await withinColdDeadline(() =>
      readMarketingReadingPricing(runtime(null).runtime, 'west', 'en'),
    )
    vi.useRealTimers()
    const warm = await readMarketingReadingPricing(
      runtime({ catalog: { plans: [], prices: [], readings: entries }, fetchedAt: Date.now() })
        .runtime,
      'west',
      'en',
    )
    expect(cold.map((reading) => reading.kind)).toEqual([
      'numerology-full',
      'tarot-spread',
      'natal-full',
    ])
    expect(cold).toEqual(warm)
    vi.doUnmock('./pricing-snapshot.server.ts')
  })

  it('共享缓存有目录时按缓存列出详批，请求不等待数据库', async () => {
    const readMarketingReadingPricing = pageReadings(
      (await import('./pricing.server.ts')).readMarketingPricingPage,
    )
    const { runtime: rt } = runtime({
      catalog: { plans: [], prices: [], readings: entries },
      fetchedAt: Date.now(),
    })
    const result = await readMarketingReadingPricing(rt, 'west', 'en')
    expect(result.map((reading) => reading.kind)).toEqual([
      'numerology-full',
      'tarot-spread',
      'natal-full',
    ])
    expect(result.every((reading) => reading.credits === 30)).toBe(true)
    // 东方站韩语从同一份目录判定，不另查库
    const ko = await readMarketingReadingPricing(rt, 'east', 'ko')
    expect(ko.map((reading) => reading.kind)).toEqual(['saju-full', 'saju-compat', 'tarot-spread'])
  })

  it('AI 配置按当前请求判定，不进缓存', async () => {
    const readMarketingReadingPricing = pageReadings(
      (await import('./pricing.server.ts')).readMarketingPricingPage,
    )
    const shared = { catalog: { plans: [], prices: [], readings: entries }, fetchedAt: Date.now() }
    expect(await readMarketingReadingPricing(runtime(shared, null).runtime, 'west', 'en')).toEqual(
      [],
    )
  })

  it('后台刷新写入共享缓存的只有套餐、价格与详批目录，不含任何用户或会话数据', async () => {
    const { createPricingCache } = await import('./pricing-cache.server.ts')
    const cache = createPricingCache()
    const { runtime: rt, put } = runtime(null)
    await cache.refresh(
      rt.cache,
      async () => ({ plans: [], prices: [], readings: entries }),
      'admin',
    )
    const stored = JSON.parse(put.mock.calls[0]?.[1] as string)
    expect(Object.keys(stored)).toEqual(['catalog', 'fetchedAt'])
    expect(Object.keys(stored.catalog)).toEqual(['plans', 'prices', 'readings'])
  })

  it('登录与未登录访客拿到同一份公开定价，下发浏览器的数据不含详批原始设置', async () => {
    const { readMarketingPricing } = await import('./pricing.server.ts')
    const shared = {
      catalog: { plans: [], prices: [], readings: entries },
      fetchedAt: Date.now(),
    }
    // 公开定价读取不接收请求与会话：两次请求（一次带登录 Cookie 的页面、一次访客）只靠运行时取数
    const first = await readMarketingPricing(runtime(shared).runtime)
    const second = await readMarketingPricing(runtime(shared).runtime)
    expect(first).toEqual(second)
    expect(first).not.toHaveProperty('readings')
    expect(JSON.stringify(first)).not.toContain('deepseek')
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
