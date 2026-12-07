// PayPal 未在 template.config 启用时（显式配置，不依赖随仓库发布的配置）：
// 十分钟组不再运行 PayPal 补收款、Stripe 等其余子任务照常；每日「已扣款未入账」检查在 Node 调度里不注册，
// 共享任务函数与核心任务入口在取数据库之前结束，且不写日志、不发告警（审查 #384 第 1 轮）。
// Cloudflare scheduled 入口的同一判断见 paypal-off-entry.test.ts。
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  runtime: vi.fn(() => ({ providers: {} })),
  captures: vi.fn(),
  compensation: vi.fn(),
  hold: vi.fn(),
  flush: vi.fn(),
  scan: vi.fn(),
}))
vi.mock('../../../template.config.ts', async (original) => {
  const { default: config } = await original<typeof import('../../../template.config.ts')>()
  return { default: { ...config, billing: { ...config.billing, providers: ['stripe'] } } }
})
vi.mock('@xuanxue/billing', async (original) => ({
  ...(await original<typeof import('@xuanxue/billing')>()),
  createPaymentRuntime: mocks.runtime,
  runPendingCaptures: mocks.captures,
  runPendingCompensations: mocks.compensation,
  runHoldSweep: mocks.hold,
  flushRefundNotifications: mocks.flush,
  scanUnrecordedPayPalPayments: mocks.scan,
}))

import type { Scheduler } from '@xuanxue/platform'
import { logJobObserver } from '@xuanxue/shared/log'
import { BILLING_RETRY_CRON, runBillingSchedule } from '../src/billing.ts'
import { PAYPAL_UNRECORDED_CRON, runPayPalUnrecordedScan } from '../src/cron/paypal-unrecorded.ts'
import { type JobsContext, registerJobsSchedules, runJobsSchedule } from '../src/handlers.ts'

const business = vi.fn(() => ({}))
const send = vi.fn()
const env = {
  config: { PAYMENT_MODE: 'test' },
  db: { business, public: business },
  cache: {},
  emailQueue: { send: vi.fn() },
  eventsQueue: { send, sendBatch: vi.fn() },
  emailTransport: { transport: 'log' },
  files: { available: true, value: { delete: vi.fn() } },
  observer: logJobObserver,
} as unknown as JobsContext
const consoleCalls = () =>
  [console.log, console.info, console.warn, console.error].flatMap(
    (fn) => (fn as unknown as { mock: { calls: unknown[][] } }).mock.calls,
  )

beforeEach(() => {
  vi.clearAllMocks()
  for (const run of [mocks.captures, mocks.compensation, mocks.hold])
    run.mockResolvedValue({ processed: 0, failures: [] })
  mocks.flush.mockResolvedValue({ queued: 0, failures: [] })
  for (const level of ['log', 'info', 'warn', 'error'] as const)
    vi.spyOn(console, level).mockImplementation(() => {})
})

/** 任意 Drizzle 链式查询都返回空结果：十分钟组里其余子任务照常执行，只是没有待处理数据 */
function emptyDb(): unknown {
  const query: unknown = new Proxy(() => {}, {
    get: (_target, key) =>
      key === 'then'
        ? (resolve: (rows: unknown[]) => unknown) => Promise.resolve([]).then(resolve)
        : query,
    apply: () => query,
  })
  return query
}

it('ten-minute group drops the PayPal capture recovery and keeps the other billing jobs', async () => {
  const db = emptyDb()
  await runBillingSchedule(BILLING_RETRY_CRON, {
    ...env,
    db: { business: () => db, public: () => db },
  } as unknown as JobsContext)
  expect(mocks.captures).not.toHaveBeenCalled()
  expect(mocks.compensation).toHaveBeenCalledOnce()
  expect(mocks.hold).toHaveBeenCalledOnce()
  const finished = consoleCalls()
    .map(([line]) => String(line))
    .filter((line) => line.includes('billing.job_finished'))
  expect(finished.some((line) => line.includes('pending_captures'))).toBe(false)
})

it('Node scheduler does not register the daily unrecorded-payment check', () => {
  const ids: string[] = []
  const scheduler = {
    register: (definition: { id: string }) => ids.push(definition.id),
    health: vi.fn(),
  } as unknown as Scheduler
  registerJobsSchedules(scheduler, env)
  expect(ids).toContain('jobs-ten-minute-maintenance-v1')
  expect(ids).not.toContain('jobs-paypal-unrecorded-v1')
})

it('shared check and core task entry stop before any database read, log or alert', async () => {
  expect(await runPayPalUnrecordedScan(env)).toEqual({
    checked: 0,
    alerted: 0,
    deferred: 0,
    incomplete: false,
    failures: [],
  })
  await runJobsSchedule(PAYPAL_UNRECORDED_CRON, new Date(), env)
  expect(business).not.toHaveBeenCalled()
  expect(mocks.runtime).not.toHaveBeenCalled()
  expect(mocks.scan).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  expect(
    consoleCalls().filter(([line]) => String(line).includes('paypal_unrecorded_scan')),
  ).toEqual([])
})
