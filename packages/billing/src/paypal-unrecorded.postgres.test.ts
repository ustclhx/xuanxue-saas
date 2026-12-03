import {
  auditLog,
  createDb,
  member,
  organization,
  plan,
  planPrice,
  purchase,
  user,
} from '@xuanxue/db'
import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeEach, expect, it } from 'vitest'
import { createPayPalProvider } from './paypal/index.ts'
import {
  scanUnrecordedPayPalPayments,
  UNRECORDED_ALERTED_ACTION,
  type UnrecordedPaymentNotice,
} from './paypal-unrecorded.ts'
import type { BillingServiceContext } from './services.ts'

const url = process.env.BILLING_TEST_DATABASE_URL
if (
  !url ||
  (!/^\/xuanxue_wt_[a-z0-9_]+$/.test(new URL(url).pathname) &&
    !(process.env.CI && new URL(url).pathname === '/xuanxue_ci'))
)
  throw new Error('Unrecorded payment scan tests require an isolated billing database')
const db = createDb({ connectionString: url })
const migrator = createDb({ connectionString: process.env.MIGRATION_DATABASE_URL ?? '' })
const id = () => crypto.randomUUID()
const now = new Date('2026-10-26T12:00:00Z')
const minutes = (value: number) => new Date(now.getTime() - value * 60_000)

type Remote = {
  order: string
  capture?: { status: string; at: Date }
  status?: number
  hang?: boolean
}
let ws: string, uid: string, pid: string, pp: string
let remote: Map<string, Remote>
let requests: { method: string; path: string }[]
let notices: UnrecordedPaymentNotice[]
let ctx: BillingServiceContext

// 离线 PayPal：只模拟 OAuth 与订单 GET；其他请求（扣款等）记下来，测试断言没有发生
const fetchMock: typeof fetch = async (input, init) => {
  const path = new URL(String(input)).pathname
  requests.push({ method: init?.method ?? 'GET', path })
  if (path === '/v1/oauth2/token')
    return Response.json({ access_token: 'offline-token', expires_in: 3600 })
  const orderId = /^\/v2\/checkout\/orders\/([A-Z0-9]+)$/.exec(path)?.[1] ?? ''
  const state = remote.get(orderId)
  if (state?.hang) return new Promise<Response>(() => {})
  if (!state || state.status) return Response.json({}, { status: state?.status ?? 404 })
  const amount = { currency_code: 'USD', value: '0.99' }
  return Response.json({
    id: orderId,
    status: state.order,
    purchase_units: [
      {
        amount,
        ...(state.capture
          ? {
              payments: {
                captures: [
                  {
                    id: `CAP${orderId}`,
                    status: state.capture.status,
                    amount,
                    create_time: state.capture.at.toISOString(),
                  },
                ],
              },
            }
          : {}),
      },
    ],
  })
}

async function seed(
  createdAt: Date,
  remoteState: Remote | null,
  status: 'pending' | 'paid' | 'failed' = 'pending',
  updatedAt = createdAt,
) {
  const purchaseId = id()
  const orderId = `O${purchaseId.replaceAll('-', '').toUpperCase()}`
  if (remoteState) remote.set(orderId, remoteState)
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
    updatedAt,
  })
  return { purchaseId, orderId }
}
const completed = (capturedMinutesAgo = 30): Remote => ({
  order: 'COMPLETED',
  capture: { status: 'COMPLETED', at: minutes(capturedMinutesAgo) },
})
const notify = async (notice: UnrecordedPaymentNotice) => {
  notices.push(notice)
}
const scan = (at = now, send = notify) =>
  scanUnrecordedPayPalPayments(ctx, at, { notify: send, workspaceIds: [ws] })

beforeEach(async () => {
  ws = id()
  uid = id()
  pid = id()
  pp = id()
  remote = new Map()
  requests = []
  notices = []
  await db
    .insert(user)
    .values({ site: 'west', id: uid, name: 'Owner', email: `${uid}@test.example` })
  await db.insert(organization).values({ site: 'west', id: ws, name: 'Scan tests', slug: ws })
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
})
afterEach(async () => {
  await db.delete(purchase).where(eq(purchase.workspaceId, ws))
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

async function snapshot() {
  return db
    .select({ id: purchase.id, status: purchase.status, updatedAt: purchase.updatedAt })
    .from(purchase)
    .where(eq(purchase.workspaceId, ws))
}
async function alertedAudits(purchaseId: string) {
  return migrator
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.action, UNRECORDED_ALERTED_ACTION), eq(auditLog.targetId, purchaseId)))
}

it('alerts once for a pending order that PayPal has captured, without touching any order', async () => {
  const row = await seed(minutes(60), completed())
  const before = await snapshot()
  const first = await scan()
  expect(first).toMatchObject({ checked: 1, alerted: 1, failures: [] })
  expect(notices).toEqual([
    {
      event: 'payment.unrecorded',
      sourceId: row.purchaseId,
      workspaceId: ws,
      site: 'west',
      reference: row.orderId.slice(-6),
      amount: 99,
      currency: 'USD',
      remoteStatus: 'COMPLETED',
      detectedAt: now.toISOString(),
    },
  ])
  expect(await alertedAudits(row.purchaseId)).toHaveLength(1)
  // 已告警的订单不再查询、不再告警
  const second = await scan(new Date(now.getTime() + 600_000))
  expect(second).toMatchObject({ checked: 0, alerted: 0 })
  expect(notices).toHaveLength(1)
  // 订单状态与轮转时间都没变，只发过订单查询（没有扣款等写请求）
  expect(await snapshot()).toEqual(before)
  expect(requests.filter((request) => request.path !== '/v1/oauth2/token')).toEqual([
    { method: 'GET', path: `/v2/checkout/orders/${row.orderId}` },
  ])
})

it('also catches an order the capture job just marked failed while PayPal shows it paid', async () => {
  const row = await seed(minutes(73 * 60), completed(70 * 60), 'failed', minutes(10))
  await scan()
  expect(notices.map((notice) => [notice.sourceId, notice.remoteStatus])).toEqual([
    [row.purchaseId, 'COMPLETED'],
  ])
  expect((await alertedAudits(row.purchaseId))[0]?.meta).toMatchObject({ localStatus: 'failed' })
})

it('reports a partially refunded capture too', async () => {
  await seed(minutes(60), {
    order: 'COMPLETED',
    capture: { status: 'PARTIALLY_REFUNDED', at: minutes(30) },
  })
  await scan()
  expect(notices.map((notice) => notice.remoteStatus)).toEqual(['PARTIALLY_REFUNDED'])
})

it('stays quiet for normal, unpaid, refunded, recorded and out-of-window orders', async () => {
  await seed(minutes(60), completed(5)) // 刚扣款：回调可能还在路上
  await seed(minutes(60), { order: 'APPROVED' })
  await seed(minutes(60), { order: 'CREATED' })
  await seed(minutes(60), { order: 'VOIDED' })
  await seed(minutes(60), {
    order: 'COMPLETED',
    capture: { status: 'REFUNDED', at: minutes(30) },
  })
  await seed(minutes(60), { order: 'COMPLETED', capture: { status: 'PENDING', at: minutes(30) } })
  await seed(minutes(60), completed(), 'paid') // 已入账
  await seed(minutes(10), completed(5)) // 订单太新，不查
  await seed(minutes(5 * 60), completed(), 'failed', minutes(2 * 60)) // 早就判失败，不再查
  const result = await scan()
  expect(result.alerted).toBe(0)
  expect(result.checked).toBe(6)
  expect(notices).toEqual([])
})

it('records nothing when PayPal cannot be queried or hangs, and retries next round', async () => {
  const failing = await seed(minutes(60), { order: 'COMPLETED', status: 503 })
  const hanging = await seed(minutes(50), { ...completed(), hang: true })
  const result = await scan()
  expect(result.alerted).toBe(0)
  expect(result.failures.map((failure) => failure.targetId).sort()).toEqual(
    [failing.purchaseId, hanging.purchaseId].sort(),
  )
  expect(await alertedAudits(failing.purchaseId)).toHaveLength(0)
  remote.set(failing.orderId, completed())
  remote.set(hanging.orderId, completed())
  expect((await scan()).alerted).toBe(2)
}, 40_000)

it('retries the alert when queueing it fails, without marking it sent', async () => {
  const row = await seed(minutes(60), completed())
  const result = await scan(now, async () => {
    throw new Error('queue unavailable')
  })
  expect(result).toMatchObject({ alerted: 0, failures: [{ targetId: row.purchaseId }] })
  expect(await alertedAudits(row.purchaseId)).toHaveLength(0)
  expect((await scan()).alerted).toBe(1)
  expect(notices).toHaveLength(1)
})

it('does nothing without a notifier or when PayPal is not enabled', async () => {
  await seed(minutes(60), completed())
  expect(await scanUnrecordedPayPalPayments(ctx, now, { workspaceIds: [ws] })).toMatchObject({
    checked: 0,
  })
  expect(
    await scanUnrecordedPayPalPayments({ ...ctx, enabledProviders: ['stripe'] }, now, {
      notify,
      workspaceIds: [ws],
    }),
  ).toMatchObject({ checked: 0 })
  expect(requests).toEqual([])
})
