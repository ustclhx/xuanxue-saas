// PayPal 开关（商户账户受限时关闭，2026-12-07）：关闭与重新启用各用显式配置，只把 'paypal' 加回
// billing.providers 即可恢复。随仓库发布的配置当前取值见 shipped-payment-config.test.ts。
// 关闭时：公开定价与应用内目录不下发 PayPal 价格、PayPal 结账在读库前被拒、PayPal 回调直接 404 且不读运行时。
import { createCheckout, createPaymentRuntime } from '@xuanxue/billing'
import type { Database } from '@xuanxue/db'
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  providers: ['stripe'] as string[],
  runtime: vi.fn(() => {
    throw new Error('runtime read')
  }),
}))
vi.mock('../../server/runtime.ts', () => ({ getWebRuntime: mocks.runtime }))
vi.mock('../../server/template-config.ts', async (original) => {
  const { templateConfig } = await original<typeof import('../../server/template-config.ts')>()
  return {
    templateConfig: {
      ...templateConfig,
      billing: {
        ...templateConfig.billing,
        get providers() {
          return mocks.providers
        },
      },
    },
  }
})
// 数据库不可达时公开页用构建快照：快照里两种价格都有（构建期过滤另见 scripts/pricing-snapshot.test.ts）
vi.mock('../marketing/pricing-snapshot.ts', () => ({
  pricingSnapshot: {
    plans: [{ id: 'pack', key: 'single', type: 'credit_pack', credits: 100 }],
    prices: [
      { planId: 'pack', provider: 'stripe', interval: null, currency: 'usd', available: true },
      { planId: 'pack', provider: 'paypal', interval: null, currency: 'usd', available: true },
    ],
    providers: [],
  },
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => options,
}))

import { handlePaymentWebhook } from '../../routes/api/billing/webhooks/$provider.ts'
import { templateConfig } from '../../server/template-config.ts'
import { readMarketingPricing } from '../marketing/pricing.server.ts'
import { customerCatalog } from './customer-data.ts'

// 两个平台的密钥都齐全：PayPal 不可用只能来自配置
const env = {
  PAYMENT_MODE: 'test',
  STRIPE_SECRET_KEY: 'sk_test_fixture',
  STRIPE_WEBHOOK_SECRET: 'whsec_fixture',
  PAYPAL_CLIENT_ID: 'paypal-client',
  PAYPAL_CLIENT_SECRET: 'paypal-secret',
  PAYPAL_WEBHOOK_ID: 'paypal-webhook',
}
const cache = { get: async () => null, put: async () => {}, delete: async () => {} }
let dbReads = 0
const untouchedDb = new Proxy({} as Database, {
  get() {
    dbReads++
    throw new Error('database read')
  },
})
/** 应用内目录的两次查询：先套餐、后价格（两种价格都已同步、在售） */
function catalogDb() {
  const results: unknown[][] = [
    [{ id: 'pack', key: 'single', type: 'credit_pack', credits: 100 }],
    ['stripe', 'paypal'].map((provider) => ({
      id: `price-${provider}`,
      planId: 'pack',
      provider,
      amount: 199,
      currency: 'usd',
      interval: null,
      active: true,
      synced: `${provider}-price`,
    })),
  ]
  const query = {
    from: () => query,
    where: () => query,
    orderBy: () => query,
    // biome-ignore lint/suspicious/noThenProperty: Drizzle 查询是可 await 的构造器
    then: (resolve: (rows: unknown[]) => unknown) =>
      Promise.resolve(results.shift() ?? []).then(resolve),
  }
  return { select: () => query } as unknown as Database
}
const providersOf = (items: readonly { provider: string }[]) => items.map((item) => item.provider)
const signedPayPalWebhook = () =>
  handlePaymentWebhook(
    new Request('https://ganjiday.com/api/billing/webhooks/paypal', {
      method: 'POST',
      headers: { 'paypal-transmission-sig': 'sig' },
      body: '{}',
    }),
    'paypal',
  )
const paypalCheckout = () =>
  createCheckout(
    { db: untouchedDb, providers: {}, enabledProviders: templateConfig.billing.providers },
    {
      workspaceId: 'ws',
      userId: 'user',
      provider: 'paypal',
      planPriceId: 'price',
      idempotencyKey: '0193e6a0-0000-7000-8000-000000000000',
      successUrl: 'https://ganjiday.com/ok',
      cancelUrl: 'https://ganjiday.com/cancel',
    },
  )

beforeEach(() => {
  vi.clearAllMocks()
  dbReads = 0
})

it('PayPal off: no PayPal provider, prices or catalog entries, even with PayPal secrets set', async () => {
  mocks.providers = ['stripe']
  const runtime = createPaymentRuntime(env, templateConfig.billing.providers, { cache })
  expect(runtime.providers.paypal).toBeUndefined()
  const pricing = await readMarketingPricing({
    publicDb: untouchedDb,
    config: env as never,
    cache: cache as never,
  })
  expect(providersOf(pricing.providers.map((p) => ({ provider: p.id })))).toEqual(['stripe'])
  expect(providersOf(pricing.prices)).toEqual(['stripe'])
  const catalog = await customerCatalog(catalogDb(), runtime.readiness)
  expect(providersOf(catalog.prices)).toEqual(['stripe'])
})

it('PayPal off: checkout is rejected before any database read and webhooks get 404 without runtime', async () => {
  mocks.providers = ['stripe']
  await expect(paypalCheckout()).rejects.toMatchObject({
    code: 'BILLING_PROVIDER_DISABLED',
    status: 400,
  })
  expect(dbReads).toBe(0)
  expect((await signedPayPalWebhook()).status).toBe(404)
  expect(mocks.runtime).not.toHaveBeenCalled()
})

it('PayPal back on (config only): prices, catalog, checkout and webhooks use PayPal again', async () => {
  mocks.providers = ['stripe', 'paypal']
  const runtime = createPaymentRuntime(env, templateConfig.billing.providers, { cache })
  expect(runtime.providers.paypal?.id).toBe('paypal')
  const pricing = await readMarketingPricing({
    publicDb: untouchedDb,
    config: env as never,
    cache: cache as never,
  })
  expect(providersOf(pricing.prices)).toEqual(['stripe', 'paypal'])
  const catalog = await customerCatalog(catalogDb(), runtime.readiness)
  expect(providersOf(catalog.prices)).toEqual(['stripe', 'paypal'])
  // 配置检查放行后进入原有的读库流程
  await expect(paypalCheckout()).rejects.toThrow('database read')
  expect(dbReads).toBeGreaterThan(0)
  // 回调进入运行时（本用例的运行时探针会抛错）
  await expect(signedPayPalWebhook()).rejects.toThrow('runtime read')
  expect(mocks.runtime).toHaveBeenCalled()
})
