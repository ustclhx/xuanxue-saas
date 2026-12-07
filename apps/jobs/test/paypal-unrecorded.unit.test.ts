import { afterEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ runtime: vi.fn(), scan: vi.fn() }))
// 本文件验证 PayPal 启用时的检查行为：显式启用 PayPal，不依赖随仓库发布的配置（关闭场景见 paypal-off.unit.test.ts）
vi.mock('../../../template.config.ts', async (original) => {
  const { default: config } = await original<typeof import('../../../template.config.ts')>()
  return { default: { ...config, billing: { ...config.billing, providers: ['stripe', 'paypal'] } } }
})
vi.mock('@xuanxue/billing', async (original) => ({
  ...(await original<typeof import('@xuanxue/billing')>()),
  createPaymentRuntime: mocks.runtime,
  scanUnrecordedPayPalPayments: mocks.scan,
}))

import { BILLING_RETRY_CRON } from '../src/billing.ts'
import {
  PAYPAL_UNRECORDED_CACHE_PREFIX,
  PAYPAL_UNRECORDED_CRON,
  PAYPAL_UNRECORDED_REQUEST_TIMEOUT_MS,
  runPayPalUnrecordedScan,
} from '../src/cron/paypal-unrecorded.ts'
import { CRON_TASK_GROUPS } from '../src/handlers.ts'

afterEach(() => {
  vi.restoreAllMocks()
  mocks.runtime.mockReset()
  mocks.scan.mockReset()
})

function env(send = vi.fn()) {
  const store = new Map<string, string>()
  return {
    env: {
      config: { PAYMENT_MODE: 'test' },
      db: { business: () => ({}) },
      cache: {
        get: async (key: string) => store.get(key) ?? null,
        put: async (key: string, value: string) => {
          store.set(key, value)
        },
      },
      emailQueue: { send: vi.fn() },
      eventsQueue: { send },
    } as never,
    store,
    send,
  }
}

it('runs on its own daily trigger, apart from the ten-minute capture group', () => {
  for (const groups of Object.values(CRON_TASK_GROUPS)) {
    expect(groups.get(PAYPAL_UNRECORDED_CRON)).toEqual([PAYPAL_UNRECORDED_CRON])
    expect(groups.get(BILLING_RETRY_CRON) ?? []).not.toContain(PAYPAL_UNRECORDED_CRON)
  }
})

it('uses its own token cache keys and a fetch with a real deadline for every PayPal request', async () => {
  mocks.runtime.mockReturnValue({ providers: {} })
  mocks.scan.mockResolvedValue({
    checked: 0,
    alerted: 0,
    deferred: 0,
    incomplete: false,
    failures: [],
  })
  const { env: context, store } = env()
  await runPayPalUnrecordedScan(context)
  const options = mocks.runtime.mock.calls[0]?.[2]
  await options.cache.put('paypal:token', 'value')
  expect([...store.keys()]).toEqual([`${PAYPAL_UNRECORDED_CACHE_PREFIX}paypal:token`])
  expect(await options.cache.get('paypal:token')).toBe('value')
  const timeout = vi.spyOn(AbortSignal, 'timeout')
  const http = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'))
  await options.fetch('https://api-m.sandbox.paypal.com/v1/oauth2/token', { method: 'POST' })
  expect(timeout).toHaveBeenCalledWith(PAYPAL_UNRECORDED_REQUEST_TIMEOUT_MS)
  expect(http.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal)
})

it('sends alerts to the operations queue and only logs failures or an exhausted budget', async () => {
  mocks.runtime.mockReturnValue({ providers: {} })
  const notice = { event: 'payment.unrecorded', sourceId: 'purchase-1' }
  mocks.scan.mockImplementation(async (_ctx, _now, options) => {
    await options.notify(notice)
    return {
      checked: 3,
      alerted: 1,
      deferred: 1,
      incomplete: true,
      failures: [{ targetId: 'p2', stage: 'notify', error: 'x' }],
    }
  })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { env: context, send } = env()
  await expect(runPayPalUnrecordedScan(context)).resolves.toMatchObject({ alerted: 1 })
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ v: 1, operations: [notice] }))
  expect(JSON.parse(String(warn.mock.calls.at(-1)?.[0]))).toMatchObject({
    event: 'paypal_unrecorded_scan.incomplete',
    failures: 1,
    deferred: 1,
    timedOut: true,
  })
})

it('records a setup failure (payment configuration unavailable) as incomplete without throwing', async () => {
  const { AppError } = await import('@xuanxue/shared')
  mocks.runtime.mockImplementation(() => {
    throw new AppError('BILLING_UNAVAILABLE', 'Payment configuration is unavailable', {
      status: 503,
    })
  })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { env: context } = env()
  await expect(runPayPalUnrecordedScan(context)).resolves.toMatchObject({ incomplete: true })
  expect(mocks.scan).not.toHaveBeenCalled()
  expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toMatchObject({
    event: 'paypal_unrecorded_scan.incomplete',
    stage: 'payment-providers',
    code: 'BILLING_UNAVAILABLE',
  })
})

it('查 PayPal 失败的订单每笔一条日志，只有固定事件、purchase id、阶段（未知）与状态码；入队等出错只进汇总', async () => {
  mocks.runtime.mockReturnValue({ providers: {} })
  const sensitive =
    'O9AB12345CD678901E payer@example.test 4321.99 USD access_token=SYNTHETICTOKEN sk_live_SYNTHETICKEY'
  mocks.scan.mockResolvedValue({
    checked: 3,
    alerted: 0,
    deferred: 0,
    incomplete: false,
    failures: [
      { targetId: 'p1', stage: 'lookup', statusCode: 401, error: sensitive },
      { targetId: 'p2', stage: 'lookup', error: sensitive },
      { targetId: 'p3', stage: 'notify', error: sensitive },
    ],
  })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const { env: context } = env()
  await runPayPalUnrecordedScan(context)
  const raw = [...warn.mock.calls, ...info.mock.calls, ...log.mock.calls].map((call) =>
    String(call[0]),
  )
  for (const value of ['O9AB12345CD678901E', 'payer@example.test', '4321.99', 'SYNTHETIC'])
    expect(raw.join('\n')).not.toContain(value)
  const lines = raw.map((line) => JSON.parse(line) as Record<string, unknown>)
  const summary = lines.find((line) => line.event === 'paypal_unrecorded_scan.incomplete')
  expect(summary).toMatchObject({ failures: 3 })
  // 日志公共字段（级别、时间等，汇总行里也有、且不是汇总专有的计数）之外，只允许这几项
  const common = new Set(
    Object.keys(summary ?? {}).filter(
      (key) => !['event', 'checked', 'alerted', 'deferred', 'timedOut', 'failures'].includes(key),
    ),
  )
  const allowed = new Set(['event', 'purchaseId', 'stage', 'statusCode'])
  const perOrder = lines.filter((line) => line.purchaseId !== undefined)
  for (const line of perOrder)
    for (const key of Object.keys(line)) expect(allowed.has(key) || common.has(key), key).toBe(true)
  expect(
    perOrder.map(({ event, purchaseId, stage, statusCode }) => ({
      event,
      purchaseId,
      stage,
      statusCode,
    })),
  ).toEqual([
    {
      event: 'paypal_unrecorded_scan.lookup_failed',
      purchaseId: 'p1',
      stage: 'unknown',
      statusCode: 401,
    },
    {
      event: 'paypal_unrecorded_scan.lookup_failed',
      purchaseId: 'p2',
      stage: 'unknown',
      statusCode: undefined,
    },
  ])
})
