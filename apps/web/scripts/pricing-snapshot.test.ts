import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CATALOG_REFRESH_MS } from '../src/features/marketing/pricing-cache.server.ts'
import { readPricingCatalog } from '../src/features/marketing/pricing-read.ts'
import {
  buildPricingSnapshot,
  examplePricingCatalog,
  pricingSnapshotPlugin,
} from './pricing-snapshot.ts'

vi.mock('../src/features/marketing/pricing-read.ts', () => ({ readPricingCatalog: vi.fn() }))

const BOTH = ['stripe', 'paypal'] as const
const STRIPE_ONLY = ['stripe'] as const
const providersOf = (catalog: { prices: readonly { provider: string }[] }) =>
  [...new Set(catalog.prices.map((price) => price.provider))].sort()

describe('构建期定价快照', () => {
  afterEach(() => vi.restoreAllMocks())

  it('数据库可达时保留真实套餐，构建读取失败时警告并使用仓库示例', async () => {
    const catalog = examplePricingCatalog()
    vi.mocked(readPricingCatalog).mockResolvedValueOnce(catalog)
    expect(await buildPricingSnapshot('postgres://build', BOTH)).toEqual(catalog)
    vi.mocked(readPricingCatalog).mockRejectedValueOnce(new Error('Connection refused'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await buildPricingSnapshot('postgres://offline', BOTH)).toEqual(catalog)
    expect(warn.mock.calls.flat().join(' ')).toContain('pricing.build_fallback')
  })

  it('详批开放数据随快照带上，但只放进服务端专用常量，不进浏览器也会用到的套餐快照', async () => {
    const readings = [
      {
        kind: 'numerology-full' as const,
        enabled: true,
        credits: 30,
        modelKey: 'deepseek-flash',
        model: { provider: 'deepseek', providerModelId: 'deepseek-chat' },
      },
    ]
    const catalog = { ...examplePricingCatalog(), project: { readings } }
    vi.mocked(readPricingCatalog).mockResolvedValueOnce(catalog)
    const built = await buildPricingSnapshot('postgres://build', BOTH)
    expect(built.project).toEqual({ readings })

    const state = globalThis as { __saasPricingSnapshot?: unknown }
    state.__saasPricingSnapshot = Promise.resolve(built)
    try {
      const plugin = pricingSnapshotPlugin('postgres://build', BOTH)
      const config = plugin.config as (
        config: object,
        env: { command: 'build' | 'serve' },
      ) => Promise<{ define: Record<string, string> }>
      const { define } = await config({}, { command: 'build' })
      expect(JSON.parse(define.__PRICING_SNAPSHOT__ ?? '')).not.toHaveProperty('project')
      expect(define.__PRICING_SNAPSHOT__).not.toContain('deepseek')
      const configEnvironment = plugin.configEnvironment as (
        name: string,
      ) => { define: Record<string, string> } | undefined
      expect(configEnvironment('client')).toBeUndefined()
      expect(
        JSON.parse(configEnvironment('ssr')?.define.__PRICING_PROJECT_SNAPSHOT__ ?? ''),
      ).toEqual({ readings })
    } finally {
      delete state.__saasPricingSnapshot
    }
  })

  it('没有构建数据库配置时仍生成只含在售积分包与月付订阅的快照', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const catalog = await buildPricingSnapshot(undefined, BOTH)
    expect(catalog.plans.map((p) => p.key)).toEqual([
      'free',
      'reading_single',
      'reading_five',
      'plus',
      'premium',
    ])
    expect(new Set(catalog.prices.map((p) => p.interval))).toEqual(new Set([null, 'month']))
    // 订阅只经 Stripe：PayPal 只有一次性价格
    expect(
      catalog.prices.filter((p) => p.provider === 'paypal').every((p) => p.interval === null),
    ).toBe(true)
    expect(catalog.prices.every((p) => !p.available)).toBe(true)
  })

  // PayPal 关闭时快照不含其价格；只把 'paypal' 加回配置即可恢复（审查 #384 第 1 轮）
  it.each([
    ['PayPal 关闭', STRIPE_ONLY, ['stripe']],
    ['PayPal 启用', BOTH, ['paypal', 'stripe']],
  ])('%s：数据库路径与示例回退都只保留启用的付款方式', async (_name, providers, expected) => {
    const both = examplePricingCatalog(BOTH)
    expect(providersOf(both)).toEqual(['paypal', 'stripe'])
    // 数据库夹具：两种价格都有，Stripe 价格启用但暂不可购买也要保留
    vi.mocked(readPricingCatalog).mockResolvedValueOnce(both)
    const fromDb = await buildPricingSnapshot('postgres://build', providers)
    expect(providersOf(fromDb)).toEqual(expected)
    expect(fromDb.prices.filter((p) => p.provider === 'stripe')).toEqual(
      both.prices.filter((p) => p.provider === 'stripe'),
    )
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(providersOf(await buildPricingSnapshot(undefined, providers))).toEqual(expected)
  })
})

it('项目附加数据只注入服务端环境，客户端快照与浏览器产物不含它', async () => {
  const state = globalThis as typeof globalThis & { __saasPricingSnapshot?: Promise<unknown> }
  const project = { extra: 'server-only' }
  state.__saasPricingSnapshot = Promise.resolve({ ...examplePricingCatalog(), project })
  try {
    const plugin = pricingSnapshotPlugin('postgres://build', BOTH)
    type Hook = (...args: unknown[]) => unknown
    const config = (await (plugin.config as Hook)({}, { command: 'build' })) as {
      define: Record<string, string>
    }
    expect(JSON.parse(config.define.__PRICING_SNAPSHOT__ ?? '')).toEqual(examplePricingCatalog())
    expect((plugin.configEnvironment as Hook)('client', {})).toBeUndefined()
    expect((plugin.configEnvironment as Hook)('ssr', {})).toEqual({
      define: { __PRICING_PROJECT_SNAPSHOT__: JSON.stringify(project) },
    })
  } finally {
    delete state.__saasPricingSnapshot
  }
})

it('调价脚本告知的分钟数与公开定价后台刷新周期一致', () => {
  const script = readFileSync(
    new URL('../../../packages/billing/src/catalog.ts', import.meta.url),
    'utf8',
  )
  const minutes = script.match(/Public pricing[^.]*?(\d+) minutes?\b/i)?.[1]
  expect(Number(minutes) * 60_000, '请同步更新调价脚本提示中的公开定价刷新分钟数').toBe(
    CATALOG_REFRESH_MS,
  )
})
