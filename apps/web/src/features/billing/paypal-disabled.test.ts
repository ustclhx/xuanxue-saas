// PayPal 因商户账户被限制而在 template.config 关闭（2026-12-07）：按随仓库发布的配置，
// 定价目录不出现 PayPal、PayPal 结账在服务端被拒、PayPal 回调直接 404 且不触发告警。
// 重新启用 PayPal（把 'paypal' 加回 billing.providers）时删除本文件。
import { createCheckout, createPaymentRuntime } from '@xuanxue/billing'
import type { Database } from '@xuanxue/db'
import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  runtime: vi.fn(() => {
    throw new Error('runtime must not be read for a disabled provider')
  }),
}))
vi.mock('../../server/runtime.ts', () => ({ getWebRuntime: mocks.runtime }))
// 数据库不可达时公开页用构建快照：快照里仍有同步过的 PayPal 价格，也不能显示为可购买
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

// 两个平台的密钥都齐全：PayPal 仍不可用，说明关闭来自配置而不是缺密钥
const env = {
  PAYMENT_MODE: 'test',
  STRIPE_SECRET_KEY: 'sk_test_fixture',
  STRIPE_WEBHOOK_SECRET: 'whsec_fixture',
  PAYPAL_CLIENT_ID: 'paypal-client',
  PAYPAL_CLIENT_SECRET: 'paypal-secret',
  PAYPAL_WEBHOOK_ID: 'paypal-webhook',
}
const cache = { get: async () => null, put: async () => {}, delete: async () => {} }
const untouchedDb = new Proxy({} as Database, {
  get() {
    throw new Error('database must not be read for a disabled provider')
  },
})

it('ships with PayPal off and Stripe on', () => {
  expect(templateConfig.billing.providers).toEqual(['stripe'])
  const runtime = createPaymentRuntime(env, templateConfig.billing.providers, { cache })
  expect(runtime.providers.paypal).toBeUndefined()
  expect(runtime.readiness.map((provider) => provider.id)).toEqual(['stripe'])
})

it('public pricing lists no PayPal option and no purchasable PayPal price', async () => {
  const catalog = await readMarketingPricing({
    publicDb: untouchedDb,
    config: env as never,
    cache: cache as never,
  })
  expect(catalog.providers.map((provider) => provider.id)).toEqual(['stripe'])
  expect(catalog.prices.map((price) => price.provider)).toEqual(['stripe'])
})

it('rejects a PayPal checkout before any database read', async () => {
  await expect(
    createCheckout(
      {
        db: untouchedDb,
        providers: {},
        enabledProviders: templateConfig.billing.providers,
      },
      {
        workspaceId: 'ws',
        userId: 'user',
        provider: 'paypal',
        planPriceId: 'price',
        idempotencyKey: '0193e6a0-0000-7000-8000-000000000000',
        successUrl: 'https://ganjiday.com/ok',
        cancelUrl: 'https://ganjiday.com/cancel',
      },
    ),
  ).rejects.toMatchObject({ code: 'BILLING_PROVIDER_DISABLED', status: 400 })
})

it('answers signed PayPal webhooks with 404 without reading the runtime or alerting', async () => {
  const response = await handlePaymentWebhook(
    new Request('https://ganjiday.com/api/billing/webhooks/paypal', {
      method: 'POST',
      headers: { 'paypal-transmission-sig': 'sig' },
      body: '{}',
    }),
    'paypal',
  )
  expect(response.status).toBe(404)
  expect(mocks.runtime).not.toHaveBeenCalled()
})
