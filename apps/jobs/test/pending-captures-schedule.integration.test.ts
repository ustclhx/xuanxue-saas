// 项目扩展（enable-paypal-checkout D4）：PayPal 待收款补跑经真实重试调度运行，取满每轮上限时结果日志为 stopped、
// 剩余订单下一轮先处理、有失败条目时为 failed，且不投递运维告警（审查 #362 第 2 轮提供的集成用例）。
// 放在项目自有文件里，不改模板共用的 billing.unit.test.ts，模板同步时少一处冲突。
// 只跑十分钟组里的 pending_captures，且只处理本用例的空间：各包集成测试并行、共用一个库，整组运行时
// hold_sweep 会扫到别的用例刚造的到期预扣（本文件没注册它们的结算处理器，报 hold_sweep 失败），
// 补收款也会把别的用例的待付款订单标成失败或读到它们的订单号。

import { env } from 'cloudflare:workers'
import { PENDING_CAPTURE_LIMIT } from '@xuanxue/billing'
import { createDb, organization, plan, planPrice, purchase, user } from '@xuanxue/db'
import { expect, it, vi } from 'vitest'
import { BILLING_JOBS, BILLING_RETRY_CRON, runBillingJobGroup } from '../src/billing.ts'

// 本用例验证 PayPal 补收款经调度运行：显式启用 PayPal，不依赖随仓库发布的配置（PayPal 当前关闭）
vi.mock('../../../template.config.ts', async (original) => {
  const { default: config } = await original<typeof import('../../../template.config.ts')>()
  return { default: { ...config, billing: { ...config.billing, providers: ['stripe', 'paypal'] } } }
})

const { fixture } = vi.hoisted(() => ({ fixture: crypto.randomUUID() }))
// 调度里的真实补收款，只多传本用例空间的范围（生产调度不传）
vi.mock('@xuanxue/billing', async (original) => {
  const actual = await original<typeof import('@xuanxue/billing')>()
  return {
    ...actual,
    runPendingCaptures: (...[ctx, now, options]: Parameters<typeof actual.runPendingCaptures>) =>
      actual.runPendingCaptures(ctx, now, { ...options, workspaceIds: [fixture] }),
  }
})

it('passes the real PayPal backlog result through the retry schedule without operations alerts', async () => {
  const db = createDb(env.HYPERDRIVE)
  const pendingCaptures = BILLING_JOBS.filter(
    (job) => job.cron === BILLING_RETRY_CRON && job.id === 'pending_captures',
  )
  expect(pendingCaptures).toHaveLength(1)
  const eligibleAt = new Date(Date.now() - 30 * 60_000)
  const orderIds = Array.from(
    { length: PENDING_CAPTURE_LIMIT + 1 },
    (_, index) => `O${fixture.replaceAll('-', '').toUpperCase()}${index}`,
  )
  const remoteReads: string[] = []
  const finished = vi.spyOn(console, 'log').mockImplementation(() => {})
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const alerts = vi.fn(async () => {})
  let failNext = false
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.hostname !== 'api-m.sandbox.paypal.com') throw new Error('unexpected host')
    if (url.pathname === '/v1/oauth2/token')
      return Response.json({ access_token: 'fixture-token', expires_in: 3600 })
    const id = url.pathname.replace(/^\/v2\/checkout\/orders\//, '')
    if (!orderIds.includes(id)) throw new Error('unexpected order operation')
    remoteReads.push(id)
    if (failNext) {
      failNext = false
      return Response.json({}, { status: 500 })
    }
    return Response.json({
      id,
      status: 'CREATED',
      purchase_units: [{ amount: { currency_code: 'USD', value: '10.00' } }],
    })
  })
  const productionContext = () =>
    runBillingJobGroup(
      pendingCaptures,
      {
        config: {
          PAYMENT_MODE: 'test',
          PAYPAL_CLIENT_ID: 'fixture-client',
          PAYPAL_CLIENT_SECRET: 'fixture-secret',
          PAYPAL_WEBHOOK_ID: 'fixture-webhook-id',
        },
        db: { business: () => db, public: () => db },
        cache: { get: async () => null, put: async () => {}, delete: async () => {} },
        emailQueue: { send: vi.fn(), sendBatch: vi.fn() },
        eventsQueue: { send: alerts, sendBatch: vi.fn() },
      },
      { billing: true, credits: true },
    )
  const jobLogs = (calls: unknown[][]) =>
    calls
      .map(([line]) => JSON.parse(String(line)))
      .filter((line) => line.job === 'pending_captures')
  try {
    await db.insert(user).values({
      id: fixture,
      site: 'west',
      name: 'Pending capture fixture',
      email: 'pending-capture-cap@example.test',
    })
    await db
      .insert(organization)
      .values({ id: fixture, site: 'west', name: 'Pending capture fixture', slug: fixture })
    await db.insert(plan).values({
      id: fixture,
      key: fixture,
      name: 'Pending capture fixture',
      type: 'credit_pack',
      credits: 10,
      features: {
        models: [],
        maxConcurrentTasks: 1,
        maxSeats: 1,
        storageGb: 1,
        publicApi: false,
        priorityQueue: false,
        watermark: false,
      },
    })
    await db.insert(planPrice).values({
      id: fixture,
      planId: fixture,
      provider: 'paypal',
      providerPriceId: fixture,
      amount: 1000,
      currency: 'USD',
    })
    await db.insert(purchase).values(
      orderIds.map((providerOrderId) => ({
        workspaceId: fixture,
        userId: fixture,
        planId: fixture,
        planPriceId: fixture,
        provider: 'paypal' as const,
        providerOrderId,
        amount: 1000,
        currency: 'USD',
        createdAt: eligibleAt,
        updatedAt: eligibleAt,
      })),
    )

    await productionContext()
    expect(remoteReads).toHaveLength(50)
    expect(new Set(remoteReads).size).toBe(50)
    const [leftover] = orderIds.filter((id) => !remoteReads.includes(id))
    expect(leftover).toBeDefined()
    expect(jobLogs(finished.mock.calls)).toEqual([
      expect.objectContaining({ event: 'billing.job_finished', outcome: 'stopped' }),
    ])
    expect(jobLogs(warnings.mock.calls)).toEqual([
      expect.objectContaining({ event: 'job.cap_reached', processed: 50 }),
    ])
    expect(jobLogs(errors.mock.calls)).toEqual([])
    expect(alerts).not.toHaveBeenCalled()

    await productionContext()
    expect(remoteReads[50]).toBe(leftover)
    expect(jobLogs(finished.mock.calls).at(-1)).toMatchObject({ outcome: 'stopped' })

    failNext = true
    await expect(productionContext()).rejects.toThrow('Billing jobs failed: pending_captures (1)')
    expect(jobLogs(finished.mock.calls).at(-1)).toMatchObject({ outcome: 'failed' })
    expect(alerts).not.toHaveBeenCalled()
  } finally {
    vi.restoreAllMocks()
    const migrator = createDb(env.HYPERDRIVE_MIGRATOR)
    const sql = migrator.$client
    await sql`delete from audit_log where workspace_id=${fixture}`
    await sql`delete from purchase where workspace_id=${fixture}`
    await sql`delete from plan_price where id=${fixture}`
    await sql`delete from plan where id=${fixture}`
    await sql`delete from organization where id=${fixture}`
    await sql`delete from "user" where id=${fixture}`
    await sql.end()
    await db.$client.end()
  }
})
