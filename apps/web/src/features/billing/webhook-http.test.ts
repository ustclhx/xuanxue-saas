import type { BillingProviders, WebhookResult } from '@xuanxue/billing'
import type { Database } from '@xuanxue/db'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const process = vi.hoisted(() => vi.fn())
vi.mock('@xuanxue/billing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xuanxue/billing')>()
  return {
    ...actual,
    processWebhook: process,
    createBillingEventHandler: () => ({}),
    createCompensationFailureHandler: () => vi.fn(),
  }
})

import { WebhookVerificationError } from '@xuanxue/billing'
import { newRequestId, withLogContext } from '@xuanxue/shared/log'
import { handleBillingWebhook, resetRejectedAlertMemo } from './webhook-http.ts'

const options = {
  db: {} as Database,
  subscriptionCreditGraceHours: 24,
  providers: { stripe: { id: 'stripe' } } as BillingProviders,
  queue: { send: vi.fn() },
}
const request = () =>
  new Request('https://example.test/api/billing/webhooks/stripe', {
    method: 'POST',
    body: '{"id":"fixture"}',
  })
beforeEach(() => process.mockReset())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})
it('does not acknowledge unavailable providers or malformed deliveries', async () => {
  expect(
    (await handleBillingWebhook(request(), 'stripe', { ...options, providers: {} })).status,
  ).toBe(503)
  expect(
    (
      await handleBillingWebhook(
        new Request('https://example.test', { method: 'POST', body: 'invalid' }),
        'stripe',
        options,
      )
    ).status,
  ).toBe(400)
  expect(process).not.toHaveBeenCalled()
})
it('rejects invalid signatures but keeps transport and business failure retryable', async () => {
  process.mockRejectedValueOnce(new WebhookVerificationError('invalid'))
  expect((await handleBillingWebhook(request(), 'stripe', options)).status).toBe(400)
  process.mockRejectedValueOnce(new Error('temporary remote failure'))
  expect((await handleBillingWebhook(request(), 'stripe', options)).status).toBe(500)
  process.mockResolvedValueOnce({ status: 'failed' } as WebhookResult)
  expect((await handleBillingWebhook(request(), 'stripe', options)).status).toBe(500)
})
it('alerts once per provider, stage and UTC day when a signed delivery is rejected, without the database', async () => {
  vi.useFakeTimers({ now: new Date('2026-12-03T23:59:00Z'), toFake: ['Date'] })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    resetRejectedAlertMemo()
    const send = vi.fn()
    // 当日合并记号放在 KV（内存替身）；options.db 是空对象，告警路径不经数据库
    const marks = new Map<string, string>()
    const background: Promise<unknown>[] = []
    const both = {
      ...options,
      providers: { stripe: { id: 'stripe' }, paypal: { id: 'paypal' } } as BillingProviders,
      queue: { send },
      cache: {
        get: async (key: string) => marks.get(key) ?? null,
        put: async (key: string, value: string) => {
          marks.set(key, value)
        },
        delete: async (key: string) => {
          marks.delete(key)
        },
      },
      // 告警在应答之后执行
      waitUntil: (promise: Promise<unknown>) => {
        background.push(promise)
      },
    }
    const signed = (provider: string) =>
      new Request(`https://example.test/api/billing/webhooks/${provider}`, {
        method: 'POST',
        headers:
          provider === 'paypal'
            ? { 'paypal-transmission-sig': 'fixture' }
            : { 'stripe-signature': 'fixture' },
        body: '{"id":"fixture"}',
      })
    const reject = async (
      provider: string,
      cause: Error,
      status: number,
      req = signed(provider),
    ) => {
      process.mockRejectedValueOnce(cause)
      expect((await handleBillingWebhook(req, provider, both)).status).toBe(status)
      await Promise.all(background)
    }
    const operations = () => send.mock.calls.map(([message]) => message.operations)
    await reject('paypal', new WebhookVerificationError('invalid'), 400)
    // 同一天同类重复被拒（平台重投、多条事件）：不再入队
    await reject('paypal', new WebhookVerificationError('invalid'), 400)
    // 验签前置条件或验签接口失败：回调同样没入库，状态码保持可重试
    await reject('paypal', new Error('PayPal webhook ID is not configured'), 500)
    await reject('stripe', new WebhookVerificationError('invalid'), 400)
    // 没带签名头的请求不是平台发的：照常应答，只记日志不告警
    await reject('paypal', new WebhookVerificationError('missing'), 400, request())
    await reject('stripe', new Error('intake'), 500, request())
    expect(operations()).toEqual([
      [{ event: 'webhook.rejected', sourceId: 'paypal:verify:2026-12-03' }],
      [{ event: 'webhook.rejected', sourceId: 'paypal:intake:2026-12-03' }],
      [{ event: 'webhook.rejected', sourceId: 'stripe:verify:2026-12-03' }],
    ])
    // 服务商未配置（适配器不存在）：应答仍为 503，带签名头的回调同样告警
    const unconfigured = await handleBillingWebhook(signed('paypal'), 'paypal', {
      ...both,
      providers: { stripe: { id: 'stripe' } } as BillingProviders,
    })
    await Promise.all(background)
    expect(unconfigured.status).toBe(503)
    expect(operations().at(-1)).toEqual([
      { event: 'webhook.rejected', sourceId: 'paypal:unconfigured:2026-12-03' },
    ])
    // 入队失败不改变应答、撤销占位：下次被拒时重试
    send.mockRejectedValueOnce(new Error('Queue unavailable'))
    await reject('stripe', new Error('verify API down'), 500)
    await reject('stripe', new Error('verify API down'), 500)
    await reject('stripe', new Error('verify API down'), 500)
    expect(operations().slice(4)).toEqual([
      [{ event: 'webhook.rejected', sourceId: 'stripe:intake:2026-12-03' }],
      [{ event: 'webhook.rejected', sourceId: 'stripe:intake:2026-12-03' }],
    ])
  } finally {
    warn.mockRestore()
    error.mockRestore()
    vi.useRealTimers()
  }
})

it('keeps the rejection alert bounded when KV is unavailable or concurrent', async () => {
  vi.useFakeTimers({ now: new Date('2026-12-04T10:00:00Z'), toFake: ['Date'] })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    resetRejectedAlertMemo()
    const send = vi.fn()
    const down = {
      ...options,
      providers: { paypal: { id: 'paypal' } } as BillingProviders,
      queue: { send },
      cache: {
        get: async () => Promise.reject(new Error('kv down')),
        put: async () => Promise.reject(new Error('kv down')),
        delete: async () => {},
      },
    }
    const signed = () =>
      new Request('https://example.test/api/billing/webhooks/paypal', {
        method: 'POST',
        headers: { 'paypal-transmission-sig': 'fixture' },
        body: '{"id":"fixture"}',
      })
    // 并发的 20 次被拒（KV 不可用）：本实例只入队一次
    await Promise.all(
      Array.from({ length: 20 }, async () => {
        process.mockRejectedValueOnce(new WebhookVerificationError('invalid'))
        return handleBillingWebhook(signed(), 'paypal', down)
      }),
    )
    expect(send).toHaveBeenCalledTimes(1)
  } finally {
    warn.mockRestore()
    vi.useRealTimers()
  }
})
it('acknowledges committed payments even when post-commit queue delivery needs recovery', async () => {
  process.mockResolvedValueOnce({
    status: 'processed',
    notification: { status: 'failed', error: 'queue' },
  } as WebhookResult)
  const response = await handleBillingWebhook(request(), 'stripe', options)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ received: true })
})

it('uses the same failure source ID until the UTC date changes', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const send = vi.fn()
  for (const [attempt, timestamp] of [
    '2026-12-04T00:01:00Z',
    '2026-12-04T23:59:59Z',
    '2026-12-05T00:00:00Z',
  ].entries()) {
    vi.setSystemTime(new Date(timestamp))
    process.mockResolvedValueOnce({
      status: 'failed',
      retryable: true,
      delivery: { id: 'daily-delivery', attempts: attempt + 1 },
    })
    const response = await handleBillingWebhook(request(), 'stripe', {
      ...options,
      queue: { send },
    })
    expect(response.status).toBe(500)
  }
  expect(send.mock.calls.map(([message]) => message.operations)).toEqual([
    [{ event: 'webhook.failed', sourceId: 'daily-delivery:2026-12-04' }],
    [{ event: 'webhook.failed', sourceId: 'daily-delivery:2026-12-04' }],
    [{ event: 'webhook.failed', sourceId: 'daily-delivery:2026-12-05' }],
  ])
})
it('enqueues the post-commit message with the request ID that its logs carry', async () => {
  const requestId = newRequestId()
  const send = vi.fn()
  const info = vi.spyOn(console, 'log').mockImplementation(() => {})
  process.mockImplementationOnce(async ({ notify }) => {
    await notify({ delivery: { id: 'delivery-1' } })
    return { status: 'processed', delivery: { id: 'delivery-1' }, notification: { status: 'sent' } }
  })
  const response = await withLogContext({ requestId }, () =>
    handleBillingWebhook(request(), 'stripe', { ...options, queue: { send } }),
  )
  expect(response.status).toBe(200)
  expect(send).toHaveBeenCalledWith({ v: 1, deliveryId: 'delivery-1', requestId })
  expect(JSON.parse(String(info.mock.calls[0]?.[0]))).toMatchObject({
    event: 'billing.webhook_processed',
    requestId,
    deliveryId: 'delivery-1',
  })
  info.mockRestore()
})

it('adds payment operations only after commit and leaves failed callback responses unchanged when enqueue fails', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-04T12:00:00Z'))
  const send = vi.fn()
  process.mockImplementationOnce(async ({ notify }) => {
    await notify({
      delivery: { id: 'delivery-2' },
      events: [
        {
          type: 'payment.succeeded',
          provider: 'stripe',
          payment: {
            providerPaymentId: 'pi_123',
            amount: 1000,
            currency: 'USD',
            metadata: { workspaceId: 'workspace-1' },
          },
        },
      ],
    })
    return { status: 'processed' }
  })
  expect(
    (await handleBillingWebhook(request(), 'stripe', { ...options, queue: { send } })).status,
  ).toBe(200)
  // 计费后处理与运营通知是两条独立消息
  expect(send.mock.calls[0]?.[0]).toEqual(
    expect.objectContaining({ v: 1, deliveryId: 'delivery-2' }),
  )
  expect(send.mock.calls[0]?.[0]).not.toHaveProperty('operations')
  expect(send.mock.calls[1]?.[0]).toMatchObject({
    v: 1,
    operations: [
      {
        event: 'payment.succeeded',
        sourceId: 'stripe:pi_123',
        workspaceId: 'workspace-1',
        amount: 1000,
        currency: 'USD',
      },
    ],
  })
  expect(send.mock.calls[1]?.[0]).not.toHaveProperty('deliveryId')
  process.mockResolvedValueOnce({
    status: 'failed',
    delivery: { id: 'failed-delivery', attempts: 2 },
  })
  send.mockRejectedValueOnce(new Error('Queue unavailable'))
  expect(
    (await handleBillingWebhook(request(), 'stripe', { ...options, queue: { send } })).status,
  ).toBe(500)
  expect(send.mock.calls[2]?.[0]).toMatchObject({
    v: 1,
    operations: [{ event: 'webhook.failed', sourceId: 'failed-delivery:2026-12-04' }],
  })
})

it('keeps the billing delivery and callback result when only the operations enqueue fails', async () => {
  const send = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('down'))
  process.mockImplementationOnce(async ({ notify }) => {
    await notify({
      delivery: { id: 'delivery-3' },
      events: [
        {
          type: 'payment.succeeded',
          provider: 'stripe',
          payment: { providerPaymentId: 'pi_456', amount: 500, currency: 'USD' },
        },
      ],
    })
    return { status: 'processed' }
  })
  expect(
    (await handleBillingWebhook(request(), 'stripe', { ...options, queue: { send } })).status,
  ).toBe(200)
  expect(send.mock.calls[0]?.[0]).toMatchObject({ v: 1, deliveryId: 'delivery-3' })
})

it('acknowledges non-retryable failures after alerting so the provider stops redelivering', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-04T12:00:00Z'))
  const send = vi.fn()
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  process.mockResolvedValueOnce({
    status: 'failed',
    retryable: false,
    error: 'BILLING_CURRENCY_MISMATCH: expected USD, received EUR',
    delivery: { id: 'eur-delivery', attempts: 1 },
  })
  const response = await handleBillingWebhook(request(), 'stripe', { ...options, queue: { send } })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ received: true })
  expect(send.mock.calls[0]?.[0]).toMatchObject({
    v: 1,
    operations: [{ event: 'webhook.failed', sourceId: 'eur-delivery:2026-12-04' }],
  })
  expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toMatchObject({
    event: 'billing.webhook_failed',
    retryable: false,
  })
  error.mockRestore()
})
