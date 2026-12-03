import {
  auditLog,
  billingCustomer,
  createDb,
  creditGrant,
  creditLedger,
  member,
  organization,
  payment,
  plan,
  planPrice,
  purchase,
  user,
  webhookEvent,
} from '@xuanxue/db'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PENDING_CAPTURE_LIMIT,
  PENDING_CAPTURE_RECORDED_ACTION,
  PENDING_CAPTURE_UNRECORDED_ACTION,
  type PendingCaptureNotice,
  runPendingCaptures,
} from './cron.ts'
import { createBillingEventHandler } from './events.ts'
import { createPayPalProvider } from './paypal/index.ts'
import { processWebhook } from './pipeline.ts'
import type { NormalizedEvent } from './provider.ts'
import { type BillingServiceContext, confirmCheckout } from './services.ts'

const url = process.env.BILLING_TEST_DATABASE_URL
if (
  !url ||
  (!/^\/xuanxue_wt_[a-z0-9_]+$/.test(new URL(url).pathname) &&
    !(process.env.CI && new URL(url).pathname === '/xuanxue_ci'))
)
  throw new Error('Pending capture tests require an isolated billing database')
const db = createDb({ connectionString: url })
const migrator = createDb({ connectionString: process.env.MIGRATION_DATABASE_URL ?? '' })
const id = () => crypto.randomUUID()
const now = new Date('2026-10-26T12:00:00Z')
const minutes = (value: number) => new Date(now.getTime() - value * 60_000)

type Remote = {
  status?: number
  order?: string
  onGet?: () => Promise<void>
  /** 扣款时间；缺省为 now（未过回调宽限） */
  capturedAt?: Date
  /** 订单查询失败的状态码（如 503），不同于订单不存在的 404 */
  getStatus?: number
  /** 扣款状态；缺省 COMPLETED */
  captureStatus?: string
}
let ws: string, uid: string, pid: string, pp: string
let remote: Map<string, Remote>
let captures: { orderId: string; requestId: string | null }[]
let gets: string[]
let paymentGets: string[]
let tokenStatus: number | undefined
let detailStatus: number | undefined
let orderProbe: ((id: string, signal: AbortSignal | null | undefined) => Promise<void>) | undefined
let ctx: BillingServiceContext

// 离线 PayPal：只模拟 OAuth、订单 GET 与 capture，不发起真实网络请求
const fetchMock: typeof fetch = async (input, init) => {
  const path = new URL(String(input)).pathname
  if (path === '/v1/oauth2/token')
    return tokenStatus
      ? Response.json({}, { status: tokenStatus })
      : Response.json({ access_token: 'offline-token', expires_in: 3600 })
  if (path === '/v1/notifications/verify-webhook-signature')
    return Response.json({ verification_status: 'SUCCESS' })
  const capture = /^\/v2\/payments\/captures\/CAP([A-Z0-9]+)$/.exec(path)
  if (capture) {
    const orderId = capture[1] ?? ''
    paymentGets.push(orderId)
    if (detailStatus) return Response.json({}, { status: detailStatus })
    return Response.json(captureBody(orderId, remote.get(orderId)))
  }
  const match = /^\/v2\/checkout\/orders\/([A-Z0-9]+)(\/capture)?$/.exec(path)
  const orderId = match?.[1] ?? ''
  const state = remote.get(orderId)
  if (match?.[2]) {
    captures.push({
      orderId,
      requestId: new Headers(init?.headers).get('PayPal-Request-Id'),
    })
    if (state?.status === 422)
      return Response.json(
        { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'INSTRUMENT_DECLINED' }] },
        { status: 422 },
      )
    return Response.json({ id: orderId, status: 'COMPLETED' })
  }
  gets.push(orderId)
  await orderProbe?.(orderId, init?.signal)
  await state?.onGet?.()
  if (state?.getStatus) return Response.json({}, { status: state.getStatus })
  if (!state || state.status === 404) return Response.json({}, { status: 404 })
  return Response.json({
    id: orderId,
    status: state.order,
    purchase_units: [
      {
        amount,
        // 已完成的订单带 capture；未完成的订单没有 payments
        ...(state.order === 'COMPLETED' || state.captureStatus
          ? { payments: { captures: [captureBody(orderId, state)] } }
          : {}),
      },
    ],
  })
}
const amount = { currency_code: 'USD', value: '0.99' }
function captureBody(orderId: string, state: Remote | undefined) {
  return {
    id: `CAP${orderId}`,
    status: state?.captureStatus ?? 'COMPLETED',
    amount,
    create_time: (state?.capturedAt ?? now).toISOString(),
    supplementary_data: { related_ids: { order_id: orderId } },
  }
}

async function seedPurchase(
  createdAt: Date,
  order: string | null,
  status: 'pending' | 'paid' = 'pending',
) {
  const purchaseId = id()
  const orderId = `O${purchaseId.replaceAll('-', '').toUpperCase()}`
  if (order) remote.set(orderId, { order })
  await db.insert(purchase).values({
    id: purchaseId,
    workspaceId: ws,
    userId: uid,
    planId: pid,
    planPriceId: pp,
    provider: 'paypal',
    providerOrderId: orderId,
    status,
    amount: 99,
    currency: 'USD',
    createdAt,
    updatedAt: createdAt,
  })
  return { purchaseId, orderId }
}
async function statusOf(purchaseId: string) {
  const [row] = await db.select().from(purchase).where(eq(purchase.id, purchaseId))
  return row?.status
}

beforeEach(async () => {
  ws = id()
  uid = id()
  pid = id()
  pp = id()
  remote = new Map()
  captures = []
  gets = []
  paymentGets = []
  tokenStatus = undefined
  detailStatus = undefined
  orderProbe = undefined
  await db
    .insert(user)
    .values({ site: 'west', id: uid, name: 'Owner', email: `${uid}@test.example` })
  await db.insert(organization).values({ site: 'west', id: ws, name: 'Capture tests', slug: ws })
  await db.insert(member).values({ id: id(), userId: uid, organizationId: ws, role: 'owner' })
  await db.insert(plan).values({
    id: pid,
    key: pid,
    name: 'Single',
    type: 'credit_pack',
    credits: 100,
    sort: 1,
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
    id: pp,
    planId: pid,
    provider: 'paypal',
    providerPriceId: `paypal:credit_pack:${pp}`,
    interval: null,
    amount: 99,
    currency: 'USD',
  })
  const values = new Map<string, string>()
  const paypal = createPayPalProvider({
    environment: 'sandbox',
    webhookId: 'FIXTURE',
    clientId: 'offline-client',
    clientSecret: 'offline-secret',
    fetch: fetchMock,
    cache: {
      get: async (key) => values.get(key) ?? null,
      put: async (key, value) => {
        values.set(key, value)
      },
    },
  })
  ctx = { db, providers: { paypal }, enabledProviders: ['paypal'] }
  // 共享隔离库中其他用例遗留的待付款订单不参与本文件的断言
  await db.update(purchase).set({ status: 'failed' }).where(eq(purchase.status, 'pending'))
})
afterEach(async () => {
  await db.delete(creditLedger).where(eq(creditLedger.workspaceId, ws))
  await db.delete(creditGrant).where(eq(creditGrant.workspaceId, ws))
  await db.delete(payment).where(eq(payment.workspaceId, ws))
  await db.delete(purchase).where(eq(purchase.workspaceId, ws))
  await db.delete(billingCustomer).where(eq(billingCustomer.workspaceId, ws))
  await db.delete(member).where(eq(member.organizationId, ws))
  await migrator.delete(auditLog).where(eq(auditLog.workspaceId, ws))
  await db.delete(organization).where(eq(organization.id, ws))
  await db.delete(user).where(eq(user.id, uid))
  await db.delete(planPrice).where(eq(planPrice.planId, pid))
  await db.delete(plan).where(eq(plan.id, pid))
})
afterAll(async () => {
  await migrator.$client.end()
  await db.$client.end()
})

describe('pending PayPal captures on PostgreSQL', () => {
  it('captures approved orders, skips completed ones and never grants credits locally', async () => {
    const approved = await seedPurchase(minutes(30), 'APPROVED')
    const completed = await seedPurchase(minutes(30), 'COMPLETED')
    const result = await runPendingCaptures(ctx, now)
    expect(result).toMatchObject({ captured: 1, failedPurchases: 0, failures: [] })
    expect(captures.map((call) => call.orderId)).toEqual([approved.orderId])
    // 入账只由付款回调完成：capture 后购买仍待付款，COMPLETED 订单也只刷新轮转时间
    expect(await statusOf(approved.purchaseId)).toBe('pending')
    expect(await statusOf(completed.purchaseId)).toBe('pending')
    const [touched] = await db.select().from(purchase).where(eq(purchase.id, completed.purchaseId))
    expect(touched?.updatedAt.getTime()).toBe(now.getTime())
  })

  it('shares one PayPal-Request-Id with a concurrent return-page capture', async () => {
    const approved = await seedPurchase(minutes(15), 'APPROVED')
    await Promise.all([
      runPendingCaptures(ctx, now),
      confirmCheckout(ctx, {
        workspaceId: ws,
        userId: uid,
        provider: 'paypal',
        providerRef: approved.orderId,
      }),
    ])
    expect(captures).toHaveLength(2)
    expect(new Set(captures.map((call) => call.requestId)).size).toBe(1)
    expect(captures[0]?.requestId).toMatch(/^[0-9a-f]{32}$/)
  })

  it('marks voided, stale unapproved and expired orders failed but never an order PayPal cannot find', async () => {
    const voided = await seedPurchase(minutes(20), 'VOIDED')
    // 404 也可能是权限或认证问题，证明不了未扣款：保留待付款、下一轮再查
    const missing = await seedPurchase(minutes(20), null)
    const stale = await seedPurchase(minutes(4 * 60), 'CREATED')
    const action = await seedPurchase(minutes(4 * 60), 'PAYER_ACTION_REQUIRED')
    const fresh = await seedPurchase(minutes(60), 'CREATED')
    const expired = await seedPurchase(minutes(73 * 60), 'APPROVED')
    const young = await seedPurchase(minutes(5), 'APPROVED')
    const result = await runPendingCaptures(ctx, now)
    expect(result.failures).toHaveLength(1)
    expect(result.failedPurchases).toBe(4)
    for (const row of [voided, stale, action, expired])
      expect(await statusOf(row.purchaseId)).toBe('failed')
    expect(await statusOf(missing.purchaseId)).toBe('pending')
    expect(await statusOf(fresh.purchaseId)).toBe('pending')
    expect(await statusOf(young.purchaseId)).toBe('pending')
    // 超过 72 小时的订单判失败前先查一次平台，未扣款才判失败且不再补 capture；不足 10 分钟的不查询
    expect(gets).toContain(expired.orderId)
    expect(gets).not.toContain(young.orderId)
    expect(captures).toEqual([])
  })

  it('does not overwrite a purchase that became paid while the order was being read', async () => {
    const paid = await seedPurchase(minutes(20), 'COMPLETED', 'paid')
    const racing = await seedPurchase(minutes(20), 'VOIDED')
    remote.set(racing.orderId, {
      order: 'VOIDED',
      onGet: async () => {
        await db.update(purchase).set({ status: 'paid' }).where(eq(purchase.id, racing.purchaseId))
      },
    })
    const result = await runPendingCaptures(ctx, now)
    expect(result.failedPurchases).toBe(0)
    expect(gets).toEqual([racing.orderId])
    expect(await statusOf(racing.purchaseId)).toBe('paid')
    expect(await statusOf(paid.purchaseId)).toBe('paid')
  })

  it('bounds each round and rotates through waiting orders', async () => {
    expect(PENDING_CAPTURE_LIMIT).toBe(50)
    const rows = [
      await seedPurchase(minutes(40), 'CREATED'),
      await seedPurchase(minutes(30), 'CREATED'),
      await seedPurchase(minutes(20), 'CREATED'),
    ]
    await runPendingCaptures(ctx, now, { limit: 2 })
    expect(gets).toEqual([rows[0]?.orderId, rows[1]?.orderId])
    await runPendingCaptures(ctx, new Date(now.getTime() + 600_000), { limit: 2 })
    // 上一轮已检查的订单刷新了 updated_at，未检查的订单排在下一轮最前
    expect(gets[2]).toBe(rows[2]?.orderId)
    expect(gets).toHaveLength(4)
  })

  it('returns a retry link for declined return-page captures and leaves the scan quiet', async () => {
    const declined = await seedPurchase(minutes(20), 'APPROVED')
    remote.set(declined.orderId, { order: 'APPROVED', status: 422 })
    await expect(
      confirmCheckout(ctx, {
        workspaceId: ws,
        userId: uid,
        provider: 'paypal',
        providerRef: declined.orderId,
      }),
    ).rejects.toMatchObject({
      code: 'BILLING_PAYMENT_DECLINED',
      details: {
        retryUrl: `https://www.sandbox.paypal.com/checkoutnow?token=${declined.orderId}`,
      },
    })
    const result = await runPendingCaptures(ctx, now)
    expect(result.failures).toEqual([])
    expect(await statusOf(declined.purchaseId)).toBe('pending')
  })

  it('restores a scan-failed purchase to paid when the verified capture arrives, granting once', async () => {
    // 平台报告订单已作废而被判失败，之后验签通过的扣款回调到达
    const late = await seedPurchase(minutes(73 * 60), 'VOIDED')
    await runPendingCaptures(ctx, now)
    expect(await statusOf(late.purchaseId)).toBe('failed')
    const event: NormalizedEvent = {
      provider: 'paypal',
      type: 'payment.succeeded',
      occurredAt: now,
      raw: {},
      payment: {
        providerPaymentId: `CAP${late.orderId}`,
        providerOrderId: late.orderId,
        providerPriceId: `paypal:credit_pack:${pp}`,
        kind: 'one_time',
        period: null,
        providerCustomerId: null,
        amount: 99,
        currency: 'USD',
        paidAt: now,
        refundedAmount: 0,
        status: 'succeeded',
        metadata: { workspaceId: ws, userId: uid, planPriceId: pp },
        raw: {},
      },
    }
    const deliveries = [id(), id()]
    try {
      // 迟到的 PAYMENT.CAPTURE.COMPLETED 及其重复投递
      for (const delivery of deliveries) {
        const verified = {
          providerEventId: delivery,
          type: 'PAYMENT.CAPTURE.COMPLETED',
          events: [event],
        }
        const result = await processWebhook({
          db,
          provider: { ...ctx.providers.paypal!, verifyWebhook: async () => verified },
          request: new Request('https://example.test'),
          rawBody: '{}',
          ...createBillingEventHandler({ db, providers: ctx.providers, now: () => now }),
        })
        expect(result.status).toBe('processed')
      }
      expect(await statusOf(late.purchaseId)).toBe('paid')
      expect(await db.select().from(payment).where(eq(payment.workspaceId, ws))).toHaveLength(1)
      const grants = await db.select().from(creditGrant).where(eq(creditGrant.workspaceId, ws))
      expect(grants).toHaveLength(1)
      expect(grants[0]?.amount).toBe(100)
    } finally {
      await db.delete(webhookEvent).where(inArray(webhookEvent.providerEventId, deliveries))
    }
  })

  it('does nothing when PayPal is not an enabled provider', async () => {
    await seedPurchase(minutes(20), 'APPROVED')
    const result = await runPendingCaptures({ ...ctx, enabledProviders: ['stripe'] }, now)
    expect(result).toMatchObject({ processed: 0, captured: 0, failures: [] })
    expect(gets).toEqual([])
  })
})

describe('PayPal captured but not recorded locally', () => {
  let notices: PendingCaptureNotice[]
  let deliveries: string[]
  const notify = async (notice: PendingCaptureNotice) => {
    notices.push(notice)
  }
  beforeEach(() => {
    notices = []
    deliveries = []
  })
  afterEach(async () => {
    if (deliveries.length)
      await db.delete(webhookEvent).where(inArray(webhookEvent.providerEventId, deliveries))
  })
  /** 模拟验签通过的 PAYMENT.CAPTURE.COMPLETED：事件与生产回调一样来自远端扣款快照 */
  async function deliverWebhook(orderId: string) {
    const paypal = ctx.providers.paypal
    if (!paypal) throw new Error('PayPal provider missing')
    const paid = await paypal.getPayment({ kind: 'one_time', providerPaymentId: `CAP${orderId}` })
    const delivery = id()
    deliveries.push(delivery)
    const event: NormalizedEvent = {
      provider: 'paypal',
      type: 'payment.succeeded',
      occurredAt: paid.paidAt,
      raw: {},
      payment: paid,
    }
    return processWebhook({
      db,
      provider: {
        ...paypal,
        verifyWebhook: async () => ({
          providerEventId: delivery,
          type: 'PAYMENT.CAPTURE.COMPLETED',
          events: [event],
        }),
      },
      request: new Request('https://example.test'),
      rawBody: '{}',
      ...createBillingEventHandler({ db, providers: ctx.providers, now: () => now }),
    })
  }
  async function ledger(purchaseId: string) {
    const payments = await db.select().from(payment).where(eq(payment.workspaceId, ws))
    const grants = await db.select().from(creditGrant).where(eq(creditGrant.workspaceId, ws))
    const audits = (action: string) =>
      migrator
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.action, action), eq(auditLog.targetId, purchaseId)))
    return {
      status: await statusOf(purchaseId),
      payments: payments.length,
      credits: grants.map((grant) => grant.amount),
      recordedAudits: (await audits(PENDING_CAPTURE_RECORDED_ACTION)).length,
      unrecordedAudits: (await audits(PENDING_CAPTURE_UNRECORDED_ACTION)).length,
      notices: notices.map((notice) => notice.event),
    }
  }
  const paidLongAgo = async (createdMinutesAgo = 60) => {
    const row = await seedPurchase(minutes(createdMinutesAgo), 'COMPLETED')
    remote.set(row.orderId, { order: 'COMPLETED', capturedAt: minutes(30) })
    return row
  }

  it('records the capture when the job runs first; a later webhook and reruns change nothing', async () => {
    const row = await paidLongAgo()
    const result = await runPendingCaptures(ctx, now, { notify })
    expect(result).toMatchObject({ recorded: 1, failedPurchases: 0, failures: [] })
    expect(await ledger(row.purchaseId)).toEqual({
      status: 'paid',
      payments: 1,
      credits: [100],
      recordedAudits: 1,
      unrecordedAudits: 0,
      notices: ['payment.recovered'],
    })
    expect(notices[0]).toEqual({
      event: 'payment.recovered',
      sourceId: row.purchaseId,
      workspaceId: ws,
      amount: 99,
      currency: 'USD',
    })
    // 迟到的回调与重复运行：仍是一笔付款、一次积分、一条告警
    expect((await deliverWebhook(row.orderId)).status).toBe('processed')
    expect((await runPendingCaptures(ctx, now, { notify })).recorded).toBe(0)
    expect(await ledger(row.purchaseId)).toMatchObject({
      payments: 1,
      credits: [100],
      recordedAudits: 1,
      notices: ['payment.recovered'],
    })
  })

  it('stays quiet when the webhook already recorded the payment', async () => {
    const row = await paidLongAgo()
    expect((await deliverWebhook(row.orderId)).status).toBe('processed')
    const result = await runPendingCaptures(ctx, now, { notify })
    expect(result.recorded).toBe(0)
    expect(await ledger(row.purchaseId)).toEqual({
      status: 'paid',
      payments: 1,
      credits: [100],
      recordedAudits: 0,
      unrecordedAudits: 0,
      notices: [],
    })
  })

  it('does not double-record or alert when the webhook commits while the job reads PayPal', async () => {
    const row = await paidLongAgo()
    remote.set(row.orderId, {
      order: 'COMPLETED',
      capturedAt: minutes(30),
      // 定时任务读订单期间回调先提交
      onGet: async () => {
        remote.set(row.orderId, { order: 'COMPLETED', capturedAt: minutes(30) })
        expect((await deliverWebhook(row.orderId)).status).toBe('processed')
      },
    })
    const result = await runPendingCaptures(ctx, now, { notify })
    expect(result).toMatchObject({ recorded: 0, failures: [] })
    expect(await ledger(row.purchaseId)).toEqual({
      status: 'paid',
      payments: 1,
      credits: [100],
      recordedAudits: 0,
      unrecordedAudits: 0,
      notices: [],
    })
  })

  it('grants once when the webhook and the job run at the same time', async () => {
    const row = await paidLongAgo()
    const [cron, hook] = await Promise.all([
      runPendingCaptures(ctx, now, { notify }),
      deliverWebhook(row.orderId),
    ])
    expect(cron.failures).toEqual([])
    expect(hook.status).toBe('processed')
    const state = await ledger(row.purchaseId)
    expect(state).toMatchObject({ status: 'paid', payments: 1, credits: [100] })
    // 谁先入账谁算：告警与审计成对出现，且至多一条
    expect(state.recordedAudits).toBe(state.notices.length)
    expect(state.recordedAudits).toBeLessThanOrEqual(1)
  })

  it('waits for the webhook during the grace period after the capture', async () => {
    const row = await seedPurchase(minutes(60), 'COMPLETED')
    remote.set(row.orderId, { order: 'COMPLETED', capturedAt: minutes(5) })
    const result = await runPendingCaptures(ctx, now, { notify })
    expect(result).toMatchObject({ recorded: 0, failedPurchases: 0, failures: [] })
    expect(await ledger(row.purchaseId)).toMatchObject({
      status: 'pending',
      payments: 0,
      credits: [],
      notices: [],
    })
  })

  it('checks PayPal before failing orders older than 72 hours', async () => {
    const paid = await paidLongAgo(73 * 60)
    const unapproved = await seedPurchase(minutes(73 * 60), 'CREATED')
    const approved = await seedPurchase(minutes(73 * 60), 'APPROVED')
    const voided = await seedPurchase(minutes(73 * 60), 'VOIDED')
    const missing = await seedPurchase(minutes(73 * 60), null)
    const result = await runPendingCaptures(ctx, now, { notify })
    expect(result).toMatchObject({ recorded: 1, failedPurchases: 3 })
    // 查不到的到期订单保留待付款并提醒人工核对一次
    expect(await ledger(missing.purchaseId)).toMatchObject({
      status: 'pending',
      unrecordedAudits: 1,
    })
    expect(await ledger(paid.purchaseId)).toMatchObject({
      status: 'paid',
      payments: 1,
      credits: [100],
    })
    expect(notices.map((notice) => notice.event).sort()).toEqual([
      'payment.recovered',
      'payment.unrecorded',
    ])
    for (const row of [unapproved, approved, voided])
      expect(await statusOf(row.purchaseId)).toBe('failed')
    // 超过 72 小时的已批准订单不再补 capture（扣款时机不变）
    expect(captures).toEqual([])
  })

  it('keeps waiting on an expired order whose capture is still pending at PayPal', async () => {
    const row = await seedPurchase(minutes(73 * 60), 'COMPLETED')
    remote.set(row.orderId, { order: 'COMPLETED', captureStatus: 'PENDING' })
    const result = await runPendingCaptures(ctx, now, { notify })
    expect(result).toMatchObject({ recorded: 0, failedPurchases: 0, failures: [] })
    expect(await ledger(row.purchaseId)).toMatchObject({ status: 'pending', notices: [] })
  })

  it('keeps an expired order pending when PayPal cannot be queried, alerting once', async () => {
    const row = await seedPurchase(minutes(73 * 60), 'COMPLETED')
    remote.set(row.orderId, { order: 'COMPLETED', getStatus: 503 })
    for (const offset of [0, 600_000]) {
      const result = await runPendingCaptures(ctx, new Date(now.getTime() + offset), { notify })
      expect(result.failures).toHaveLength(1)
      expect(result.failedPurchases).toBe(0)
    }
    expect(await ledger(row.purchaseId)).toMatchObject({
      status: 'pending',
      payments: 0,
      credits: [],
      unrecordedAudits: 1,
      notices: ['payment.unrecorded'],
    })
    // 平台恢复后照常补入账
    remote.set(row.orderId, { order: 'COMPLETED', capturedAt: minutes(30) })
    expect((await runPendingCaptures(ctx, now, { notify })).recorded).toBe(1)
    expect(await ledger(row.purchaseId)).toMatchObject({
      status: 'paid',
      credits: [100],
      notices: ['payment.unrecorded', 'payment.recovered'],
    })
  })

  it('does not alert when a young order cannot be queried', async () => {
    const row = await seedPurchase(minutes(60), 'COMPLETED')
    remote.set(row.orderId, { order: 'COMPLETED', getStatus: 503 })
    const result = await runPendingCaptures(ctx, now, { notify })
    expect(result.failures).toHaveLength(1)
    expect(await ledger(row.purchaseId)).toMatchObject({ status: 'pending', notices: [] })
  })

  it('alerts once and grants nothing when a captured payment cannot be recorded', async () => {
    const row = await paidLongAgo()
    // 本地价格与平台扣款金额不一致：入账校验拒绝
    await db.update(planPrice).set({ amount: 199 }).where(eq(planPrice.id, pp))
    for (const offset of [0, 600_000]) {
      const result = await runPendingCaptures(ctx, new Date(now.getTime() + offset), { notify })
      expect(result).toMatchObject({ recorded: 0, failedPurchases: 0 })
      expect(result.failures).toHaveLength(1)
    }
    expect(await ledger(row.purchaseId)).toEqual({
      status: 'pending',
      payments: 0,
      credits: [],
      recordedAudits: 0,
      unrecordedAudits: 1,
      notices: ['payment.unrecorded'],
    })
  })

  const replayHeaders = {
    'paypal-auth-algo': 'SHA256withRSA',
    'paypal-cert-url': 'https://api.sandbox.paypal.com/v1/notifications/certs/FIXTURE',
    'paypal-transmission-id': 'FIXTURE',
    'paypal-transmission-sig': 'FIXTURE',
    'paypal-transmission-time': now.toISOString(),
  }

  async function deliverThroughAdapter(
    row: Awaited<ReturnType<typeof paidLongAgo>>,
    delivery: string,
    receivedAt: Date,
  ) {
    const paypal = ctx.providers.paypal!
    const rawBody = JSON.stringify({
      id: delivery,
      event_type: 'PAYMENT.CAPTURE.COMPLETED',
      create_time: minutes(30).toISOString(),
      resource: captureBody(row.orderId, remote.get(row.orderId)),
    })
    deliveries.push(delivery)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(receivedAt)
    try {
      return await processWebhook({
        db,
        provider: paypal,
        request: new Request('https://example.test', {
          method: 'POST',
          headers: replayHeaders,
          body: rawBody,
        }),
        rawBody,
        ...createBillingEventHandler({ db, providers: ctx.providers, now: () => receivedAt }),
      })
    } finally {
      vi.useRealTimers()
    }
  }

  const hoursLater = new Date(now.getTime() + 4 * 3_600_000)
  // 手动控制先后的 Promise（测试库的 lib 版本没有 Promise.withResolvers）
  function deferred() {
    let resolve!: () => void
    const promise = new Promise<void>((done) => {
      resolve = done
    })
    return { promise, resolve }
  }

  it('authentic adapter path receives a four-hour late callback and stable-ID replay', async () => {
    const row = await paidLongAgo(73 * 60)
    const eventId = id()
    await runPendingCaptures(ctx, now, { notify })
    const expected = {
      status: 'paid',
      payments: 1,
      credits: [100],
      recordedAudits: 1,
      unrecordedAudits: 0,
      notices: ['payment.recovered'],
    }
    expect(await ledger(row.purchaseId)).toEqual(expected)
    expect((await deliverThroughAdapter(row, eventId, hoursLater)).status).toBe('processed')
    expect((await deliverThroughAdapter(row, eventId, hoursLater)).status).toBe('duplicate')
    await runPendingCaptures(ctx, hoursLater, { notify })
    expect(await ledger(row.purchaseId)).toEqual(expected)
    const entries = await db.select().from(creditLedger).where(eq(creditLedger.workspaceId, ws))
    expect(entries.filter((entry) => entry.delta === 100)).toHaveLength(1)
  })

  it('authentic callback first preserves one payment, one grant and no recovery audit', async () => {
    const row = await paidLongAgo()
    expect((await deliverThroughAdapter(row, id(), now)).status).toBe('processed')
    await runPendingCaptures(ctx, hoursLater, { notify })
    expect(await ledger(row.purchaseId)).toEqual({
      status: 'paid',
      payments: 1,
      credits: [100],
      recordedAudits: 0,
      unrecordedAudits: 0,
      notices: [],
    })
  })

  it('two scheduled runs and callback overlap for the same completed capture', async () => {
    const row = await paidLongAgo()
    const selected = deferred()
    const unblock = deferred()
    let reached = 0
    remote.set(row.orderId, {
      order: 'COMPLETED',
      capturedAt: minutes(30),
      onGet: async () => {
        reached++
        if (reached === 3) selected.resolve()
        await unblock.promise
      },
    })
    const first = runPendingCaptures(ctx, now, { notify })
    const second = runPendingCaptures(ctx, now, { notify })
    const webhook = deliverThroughAdapter(row, id(), now)
    await selected.promise
    unblock.resolve()
    const [a, b, hook] = await Promise.all([first, second, webhook])
    expect(a.failures).toEqual([])
    expect(b.failures).toEqual([])
    expect(hook.status).toBe('processed')
    const state = await ledger(row.purchaseId)
    expect(state).toMatchObject({
      status: 'paid',
      payments: 1,
      credits: [100],
      unrecordedAudits: 0,
    })
    expect(state.recordedAudits).toBeLessThanOrEqual(1)
    expect(state.notices).toEqual(state.recordedAudits ? ['payment.recovered'] : [])
  })

  it.each(['timeout', 'unknown order status'])(
    'expired order retains pending on %s',
    async (caseName) => {
      const row = await paidLongAgo(73 * 60)
      remote.set(
        row.orderId,
        caseName === 'timeout'
          ? {
              order: 'COMPLETED',
              onGet: async () => {
                throw new DOMException('fixture timeout', 'TimeoutError')
              },
            }
          : { order: 'UNKNOWN_FUTURE_STATUS' },
      )
      await runPendingCaptures(ctx, now, { notify })
      await runPendingCaptures(ctx, hoursLater, { notify })
      expect(await ledger(row.purchaseId)).toEqual({
        status: 'pending',
        payments: 0,
        credits: [],
        recordedAudits: 0,
        unrecordedAudits: 1,
        notices: ['payment.unrecorded'],
      })
    },
  )

  it('a 404 from OAuth cannot prove an expired order was not paid', async () => {
    const row = await paidLongAgo(73 * 60)
    tokenStatus = 404
    await runPendingCaptures(ctx, now, { notify })
    expect(await ledger(row.purchaseId)).toMatchObject({
      status: 'pending',
      payments: 0,
      notices: ['payment.unrecorded'],
    })
  })

  it('completed order emits an alert when capture detail cannot be read', async () => {
    const row = await paidLongAgo()
    detailStatus = 503
    await runPendingCaptures(ctx, now, { notify })
    await runPendingCaptures(ctx, hoursLater, { notify })
    expect(await ledger(row.purchaseId)).toEqual({
      status: 'pending',
      payments: 0,
      credits: [],
      recordedAudits: 0,
      unrecordedAudits: 1,
      notices: ['payment.unrecorded'],
    })
  })

  it('overlapping runs write one unrecorded audit for the same order', async () => {
    const row = await paidLongAgo(73 * 60)
    remote.set(row.orderId, { order: 'COMPLETED', getStatus: 503 })
    let first: ReturnType<typeof runPendingCaptures>
    let second: ReturnType<typeof runPendingCaptures>
    await migrator.transaction(async (tx) => {
      await tx.execute(sql`LOCK TABLE audit_log IN SHARE MODE`)
      first = runPendingCaptures(ctx, now, { notify })
      second = runPendingCaptures(ctx, now, { notify })
      const stop = Date.now() + 2500
      while (Date.now() < stop) {
        const [locks] = await tx.execute(sql`
          SELECT count(*)::int AS n FROM pg_locks
          WHERE relation = 'audit_log'::regclass AND mode = 'RowExclusiveLock' AND NOT granted
        `)
        if (Number(locks?.n) === 2) return
        await new Promise((resolve) => setTimeout(resolve, 15))
      }
    })
    await Promise.all([first!, second!])
    expect(await ledger(row.purchaseId)).toMatchObject({
      status: 'pending',
      unrecordedAudits: 1,
      notices: ['payment.unrecorded'],
    })
  })

  it.each(['recovered', 'unrecorded'])(
    'retries %s notification after first enqueue fails',
    async (kind) => {
      const row = await paidLongAgo(73 * 60)
      if (kind === 'unrecorded') remote.set(row.orderId, { order: 'COMPLETED', getStatus: 503 })
      let callCount = 0
      const send = async (notice: PendingCaptureNotice) => {
        if (++callCount === 1) throw new Error('fixture queue unavailable')
        await notify(notice)
      }
      await runPendingCaptures(ctx, now, { notify: send })
      await runPendingCaptures(ctx, hoursLater, { notify: send })
      expect(await ledger(row.purchaseId)).toMatchObject({
        status: kind === 'recovered' ? 'paid' : 'pending',
        payments: kind === 'recovered' ? 1 : 0,
        notices: [`payment.${kind}`],
      })
    },
  )

  it('no stale unrecorded warning after a real callback commits during the order query', async () => {
    const row = await paidLongAgo(73 * 60)
    remote.set(row.orderId, {
      order: 'COMPLETED',
      capturedAt: minutes(30),
      getStatus: 503,
      onGet: async () => {
        remote.set(row.orderId, { order: 'COMPLETED', capturedAt: minutes(30) })
        expect((await deliverThroughAdapter(row, id(), now)).status).toBe('processed')
      },
    })
    await runPendingCaptures(ctx, now, { notify })
    expect(await ledger(row.purchaseId)).toMatchObject({
      status: 'paid',
      payments: 1,
      credits: [100],
      unrecordedAudits: 0,
      notices: [],
    })
  })

  it('a hanging order query leaves room for another order in the same round', async () => {
    const row = await paidLongAgo(73 * 60)
    const next = await paidLongAgo(60)
    let hasSignal = false
    orderProbe = async (orderId, signal) => {
      if (orderId !== row.orderId) return
      hasSignal = Boolean(signal)
      throw new DOMException('fixture timeout', 'TimeoutError')
    }
    await runPendingCaptures(ctx, now, { notify })
    expect(await statusOf(next.purchaseId)).toBe('paid')
    expect(hasSignal).toBe(true)
  })

  it.each(['UNKNOWN_FUTURE_STATUS', 'PENDING'])(
    'capture state %s on an approved order never starts another capture',
    async (captureStatus) => {
      const row = await seedPurchase(minutes(40), 'APPROVED')
      remote.set(row.orderId, { order: 'APPROVED', captureStatus })
      await runPendingCaptures(ctx, now, { notify })
      expect(await statusOf(row.purchaseId)).toBe('pending')
      expect(captures).toEqual([])
    },
  )

  it('partial refund with incomplete local state is surfaced without granting credits', async () => {
    const row = await paidLongAgo(73 * 60)
    remote.set(row.orderId, {
      order: 'COMPLETED',
      captureStatus: 'PARTIALLY_REFUNDED',
      capturedAt: minutes(30),
    })
    await runPendingCaptures(ctx, now, { notify })
    const state = await ledger(row.purchaseId)
    expect(state.credits).toEqual([])
    expect(state).toMatchObject({ status: 'pending', notices: ['payment.unrecorded'] })
  })
})
