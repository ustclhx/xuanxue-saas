import type { QueueBatch, QueueMessage } from '@xuanxue/platform'
import { AppError } from '@xuanxue/shared'
import { logJobObserver } from '@xuanxue/shared/log'
import { afterEach, expect, it, vi } from 'vitest'
import type { BillingEnv } from '../src/billing.ts'
import {
  operationsAmount,
  parseOperationsMessage,
  sendOperationsChannel,
} from '../src/notifications/operations.ts'
import { handleBillingBatch } from '../src/queues/billing.ts'

const deliver = vi.hoisted(() => vi.fn())
vi.mock('../src/notifications/operations.ts', async (original) => ({
  ...(await original<typeof import('../src/notifications/operations.ts')>()),
  deliverOperations: deliver,
}))
afterEach(() => vi.restoreAllMocks())
it('accepts the plain event types but rejects malformed envelopes and drops unrecognized private fields', () => {
  for (const event of [
    'payment.succeeded',
    'refund.requested',
    'webhook.failed',
    'webhook.rejected',
    'payment.unrecorded',
    'reconciliation.failed',
    'billing.daily_incomplete',
    'reconciliation.subscription_missing',
    'reconciliation.provider_mismatch',
    'reconciliation.test_subscriptions_missing',
    'reconciliation.cancel_unconfirmed',
    'admin.step_up.rescue',
  ]) {
    expect(
      parseOperationsMessage({
        v: 1,
        requestId: 'req-1',
        operations: [{ event, sourceId: 'id-1', token: 'private' }],
      }),
    ).toEqual({ requestId: 'req-1', operations: [{ event, sourceId: 'id-1' }] })
  }
  expect(
    parseOperationsMessage({
      v: 1,
      operations: [
        {
          event: 'ops.bulk_job.guard_tripped',
          sourceId: 'bulk_job:files-cleanup:rows-out-of-range:2026-11-25',
          count: 2,
        },
      ],
    }),
  ).toEqual({
    requestId: undefined,
    operations: [
      {
        event: 'ops.bulk_job.guard_tripped',
        sourceId: 'bulk_job:files-cleanup:rows-out-of-range:2026-11-25',
        count: 2,
      },
    ],
  })
  expect(
    parseOperationsMessage({
      v: 1,
      operations: [{ event: 'ops.bulk_job.guard_tripped', sourceId: 'x', count: -1 }],
    }),
  ).toBeNull()
  expect(parseOperationsMessage({ v: 1, deliveryId: 'old-message' })).toBeNull()
  expect(
    parseOperationsMessage({ v: 1, operations: [{ event: 'unknown', sourceId: '1' }] }),
  ).toBeNull()
  expect(
    parseOperationsMessage({
      v: 1,
      operations: [{ event: 'payment.succeeded', sourceId: '1', amount: -1 }],
    }),
  ).toBeNull()
})
it('treats Telegram API rejection and Discord HTTP failure as retryable without exposing endpoint secrets', async () => {
  const channels = {
    telegramBotToken: 'private-token',
    telegramChatId: '-1',
    discordWebhookUrl: 'https://discord.com/api/webhooks/1/private-webhook',
    webhookUrl: '',
    webhookSecret: '',
  }
  const event = { event: 'webhook.failed' as const, sourceId: 'delivery-1' }
  const http = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ ok: false }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
  await expect(sendOperationsChannel('telegram', channels, event)).rejects.toThrow(
    'Operations telegram delivery failed',
  )
  await expect(sendOperationsChannel('discord', channels, event)).rejects.toThrow(
    'Operations discord delivery failed',
  )
  expect(http.mock.calls[1]?.[0]).toBe(`${channels.discordWebhookUrl}?wait=true`)
})

it('retries ordinary operations errors then records exhaustion while billing is disabled', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const event = { event: 'webhook.failed', sourceId: 'delivery-1' }
  const entry: QueueMessage<unknown> = {
    id: 'operations',
    body: { v: 1, operations: [event], requestId: 'original-request' },
    attempts: 2,
    timestamp: new Date(),
    ack: vi.fn(),
    retry: vi.fn(),
  }
  const batch = { messages: [entry] } as unknown as QueueBatch<unknown>
  const db = {}
  const env = { db: { business: () => db } } as unknown as BillingEnv
  deliver.mockRejectedValue(
    new AppError('OPERATIONS_TELEGRAM_DELIVERY_FAILED', 'Operations telegram delivery failed', {
      status: 503,
    }),
  )
  const failed = vi.fn().mockResolvedValue(undefined)
  const options = { billingEnabled: false, deadLetters: { failed } }
  await handleBillingBatch(batch, env, logJobObserver, options)
  expect(entry.retry).toHaveBeenCalledWith({ delaySeconds: 60 })
  expect(failed).not.toHaveBeenCalled()
  const exhausted = { ...entry, attempts: 6, retry: vi.fn() }
  await handleBillingBatch(
    { messages: [exhausted] } as unknown as QueueBatch<unknown>,
    env,
    logJobObserver,
    options,
  )
  expect(failed).toHaveBeenCalledWith(exhausted, {
    code: 'OPERATIONS_TELEGRAM_DELIVERY_FAILED',
    retryable: true,
  })
  expect(exhausted.retry).not.toHaveBeenCalled()
  expect(entry.ack).not.toHaveBeenCalled()
  expect(deliver).toHaveBeenCalledWith(db, event)
  expect(vi.mocked(console.warn).mock.calls.flat().join('\n')).toContain(
    '"requestId":"original-request"',
  )
})

it('formats operations amounts per currency exponent instead of dividing by 100', () => {
  expect(operationsAmount(199, 'usd')).toBe('1.99 USD')
  expect(operationsAmount(6500, 'TWD')).toBe('65.00 TWD')
  expect(operationsAmount(2800, 'KRW')).toBe('2800 KRW')
  expect(operationsAmount(100, 'EUR')).toBe('100 EUR (minor units)')
})

it('carries the unrecorded-payment handling fields and rejects malformed ones', () => {
  const entry = {
    event: 'payment.unrecorded',
    sourceId: '01890a5d-ac96-774b-bcce-b302099a8057:2026-12-03',
    orderId: '01890a5d-ac96-774b-bcce-b302099a8057',
    workspaceId: '01890a5d-ac96-774b-bcce-b302099a8058',
    site: 'west',
    reference: 'ABC123',
    amount: 199,
    currency: 'USD',
    remoteStatus: 'COMPLETED',
    detectedAt: '2026-12-03T12:00:00.000Z',
    pack: 'reading_single',
    credits: 50,
    expiryDays: 365,
  }
  expect(parseOperationsMessage({ v: 1, operations: [entry] })?.operations).toEqual([entry])
  for (const bad of [
    { site: 'West Site' },
    { orderId: 'not-a-uuid' },
    { reference: 'has spaces' },
    { remoteStatus: 'completed; drop' },
    { detectedAt: 'yesterday' },
    { pack: 'Starter Pack' },
    { credits: -1 },
  ])
    expect(parseOperationsMessage({ v: 1, operations: [{ ...entry, ...bad }] })).toBeNull()
})

it('puts the handling fields into the alert text', async () => {
  const http = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ ok: true }))
  await sendOperationsChannel(
    'discord',
    {
      telegramBotToken: '',
      telegramChatId: '',
      discordWebhookUrl: 'https://discord.com/api/webhooks/1/fixture',
      webhookUrl: '',
      webhookSecret: '',
    },
    {
      event: 'payment.unrecorded',
      sourceId: '01890a5d-ac96-774b-bcce-b302099a8057:2026-12-03',
      orderId: '01890a5d-ac96-774b-bcce-b302099a8057',
      site: 'east',
      reference: 'ABC123',
      amount: 699,
      currency: 'USD',
      remoteStatus: 'COMPLETED',
      detectedAt: '2026-12-03T12:00:00.000Z',
      pack: 'reading_five',
      credits: 150,
      expiryDays: 365,
    },
  )
  const body = JSON.parse(String(http.mock.calls[0]?.[1]?.body)) as { content: string }
  expect(body.content).toContain('docs/runbooks/paypal-unrecorded.md')
  for (const line of [
    'Order: 01890a5d-ac96-774b-bcce-b302099a8057',
    'Site: east',
    'PayPal order ends with: ABC123',
    'Amount: 6.99 USD',
    'PayPal status: COMPLETED',
    'Detected: 2026-12-03T12:00:00.000Z',
    'Credit pack: reading_five, 150 credits, valid 365 days from payment',
  ])
    expect(body.content).toContain(line)
})
