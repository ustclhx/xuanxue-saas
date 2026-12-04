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
  /** 出错时的响应体（PayPal 错误格式）；`empty` 为空响应体，`raw` 为原样文本 */
  body?: unknown
  empty?: boolean
  raw?: string
  hang?: boolean
  /** 订单查询延迟返回的毫秒数 */
  delayMs?: number
  /** 订单查询返回前调用（测试用来推进时钟） */
  beforeReply?: () => void
}
let ws: string, uid: string, pid: string, pp: string
let remote: Map<string, Remote>
let requests: { method: string; path: string }[]
let notices: UnrecordedPaymentNotice[]
/** 设了就让取访问令牌按这个状态码与响应体失败（模拟凭据失效等） */
let tokenFailure: { status: number; body: unknown } | undefined
let ctx: BillingServiceContext

// 离线 PayPal：只模拟 OAuth 与订单 GET；其他请求（扣款等）记下来，测试断言没有发生
const fetchMock: typeof fetch = async (input, init) => {
  const path = new URL(String(input)).pathname
  requests.push({ method: init?.method ?? 'GET', path })
  if (path === '/v1/oauth2/token')
    return tokenFailure
      ? Response.json(tokenFailure.body, { status: tokenFailure.status })
      : Response.json({ access_token: 'offline-token', expires_in: 3600 })
  const orderId = /^\/v2\/checkout\/orders\/([A-Z0-9]+)$/.exec(path)?.[1] ?? ''
  const state = remote.get(orderId)
  if (state?.hang) return new Promise<Response>(() => {})
  if (state?.delayMs) await new Promise((resolve) => setTimeout(resolve, state.delayMs))
  state?.beforeReply?.()
  if (state?.raw !== undefined) return new Response(state.raw, { status: state.status ?? 200 })
  if (state?.empty) return new Response(null, { status: state.status ?? 404 })
  if (!state || state.status)
    return Response.json(state?.body ?? {}, { status: state?.status ?? 404 })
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
  tokenFailure = undefined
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
    creditExpiryDays: 365,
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
const day = 86_400_000

it('alerts for a pending order that PayPal has captured, without touching any order', async () => {
  const row = await seed(minutes(60), completed())
  const before = await snapshot()
  expect(await scan()).toMatchObject({ checked: 1, alerted: 1, failures: [] })
  expect(notices).toEqual([
    {
      event: 'payment.unrecorded',
      // 投递标识按「订单 + UTC 日期」
      sourceId: `${row.purchaseId}:2026-10-26`,
      orderId: row.purchaseId,
      workspaceId: ws,
      site: 'west',
      reference: row.orderId.slice(-6),
      amount: 99,
      currency: 'USD',
      remoteStatus: 'COMPLETED',
      detectedAt: expect.any(String),
      pack: pid,
      credits: 100,
      expiryDays: 365,
    },
  ])
  const detected = Date.parse(notices[0]?.detectedAt ?? '')
  expect(detected - now.getTime()).toBeGreaterThanOrEqual(0)
  expect(detected - now.getTime()).toBeLessThan(60_000)
  expect((await alertedAudits(row.purchaseId))[0]?.meta).toMatchObject({
    providerOrderId: row.orderId,
    localStatus: 'pending',
    planPriceId: pp,
  })
  // 订单状态与 updated_at 都没变，只发过订单查询（没有扣款等写请求）
  expect(await snapshot()).toEqual(before)
  expect(requests.filter((request) => request.path !== '/v1/oauth2/token')).toEqual([
    { method: 'GET', path: `/v2/checkout/orders/${row.orderId}` },
  ])
})

it('alerts an order at most once per UTC day and reminds again the next day while unrecorded', async () => {
  const row = await seed(minutes(60), completed())
  await scan()
  // 同一天再运行：已告警的跳过，也不再查询
  expect(await scan(new Date(now.getTime() + 3_600_000))).toMatchObject({ checked: 0, alerted: 0 })
  expect(notices).toHaveLength(1)
  // 第二天仍未处理：再提醒一次
  expect((await scan(new Date(now.getTime() + day))).alerted).toBe(1)
  expect(notices.map((notice) => [notice.orderId, notice.sourceId])).toEqual([
    [row.purchaseId, `${row.purchaseId}:2026-10-26`],
    [row.purchaseId, `${row.purchaseId}:2026-10-27`],
  ])
  // 已入账后不再提醒
  await db.update(purchase).set({ status: 'paid' }).where(eq(purchase.id, row.purchaseId))
  expect(await scan(new Date(now.getTime() + 2 * day))).toMatchObject({ checked: 0 })
})

it('checks every unrecorded order of the last 35 days in one run', async () => {
  const rows = []
  for (let index = 0; index < 60; index++)
    rows.push(await seed(minutes(60 + index * 30), { order: 'APPROVED' }))
  const paid = await seed(minutes(20 * 24 * 60), completed(19 * 24 * 60), 'failed')
  const result = await scan()
  expect(result).toMatchObject({ checked: 61, alerted: 1, deferred: 0 })
  expect(notices.map((notice) => notice.orderId)).toEqual([paid.purchaseId])
  expect(rows).toHaveLength(60)
})

it('catches an order the capture job already marked failed while PayPal shows it paid', async () => {
  const row = await seed(minutes(73 * 60), completed(70 * 60), 'failed', minutes(10))
  await scan()
  expect(notices.map((notice) => [notice.orderId, notice.remoteStatus])).toEqual([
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
  await seed(minutes(36 * 24 * 60), completed(), 'failed') // 超过 35 天，不查
  const result = await scan()
  expect(result.alerted).toBe(0)
  expect(result.checked).toBe(6)
  expect(notices).toEqual([])
})

it('records nothing when PayPal cannot be queried or hangs, and alerts on the next run', async () => {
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
  expect((await scan(new Date(now.getTime() + 600_000))).alerted).toBe(2)
}, 40_000)

it('does not mark the order alerted when queueing fails, so the next run tries again', async () => {
  const row = await seed(minutes(60), completed())
  const result = await scan(now, async () => {
    throw new Error('queue unavailable')
  })
  expect(result).toMatchObject({ alerted: 0, failures: [{ targetId: row.purchaseId }] })
  expect(await alertedAudits(row.purchaseId)).toHaveLength(0)
  expect((await scan(new Date(now.getTime() + 600_000))).alerted).toBe(1)
  expect(notices).toHaveLength(1)
})

it('stops starting new lookups when the run budget is used up and reports the run as incomplete', async () => {
  for (let index = 0; index < 3; index++) await seed(minutes(60 + index), completed())
  let fakeNow = 0
  const result = await scanUnrecordedPayPalPayments(ctx, now, {
    notify,
    workspaceIds: [ws],
    budgetMs: 1_000,
    // 每次读时钟前进 600 毫秒：第一单之后预算用尽
    clock: () => {
      fakeNow += 600
      return fakeNow
    },
  })
  // 预算在准备读取或查询途中用完：记为未查完、不抛错，没查到的下一次运行再查
  expect(result.incomplete).toBe(true)
  expect(result.alerted).toBeLessThan(3)
  expect((await scan(new Date(now.getTime() + 600_000))).alerted).toBe(3 - result.alerted)
})

it('does not send when the lookup comes back after the run budget, and records the run as incomplete', async () => {
  const row = await seed(minutes(60), completed())
  // 查询在预算前开始、预算后才返回
  remote.set(row.orderId, { ...completed(), delayMs: 300 })
  const result = await scanUnrecordedPayPalPayments(ctx, now, {
    notify,
    workspaceIds: [ws],
    budgetMs: 150,
  })
  expect(result).toMatchObject({ alerted: 0, incomplete: true, deferred: 1 })
  expect(notices).toEqual([])
  expect(await alertedAudits(row.purchaseId)).toHaveLength(0)
})

it('marks the run incomplete when the last lookup returns after the budget, even with nothing to alert', async () => {
  const row = await seed(minutes(60), { order: 'APPROVED' })
  let fakeNow = 0
  // 查询返回前时钟已越过预算（结果先于计时器回来）
  remote.set(row.orderId, { order: 'APPROVED', beforeReply: () => (fakeNow = 10_000) })
  const result = await scanUnrecordedPayPalPayments(ctx, now, {
    notify,
    workspaceIds: [ws],
    budgetMs: 5_000,
    clock: () => fakeNow,
  })
  expect(result).toMatchObject({ alerted: 0, incomplete: true })
  expect(notices).toEqual([])
})

it('marks the run incomplete when even an empty candidate read finishes after the budget', async () => {
  let calls = 0
  // 起点与开始前的检查各读一次时钟，之后时钟越过预算
  const result = await scanUnrecordedPayPalPayments(ctx, now, {
    notify,
    workspaceIds: [ws],
    budgetMs: 5_000,
    clock: () => (++calls <= 2 ? 0 : 10_000),
  })
  expect(result).toMatchObject({ checked: 0, alerted: 0, incomplete: true })
})

it('reports a run whose candidate query fails as incomplete instead of throwing', async () => {
  await seed(minutes(60), completed())
  const broken = new Proxy(db, {
    get(target, key) {
      if (key === 'select')
        return () => {
          throw new Error('simulated database timeout')
        }
      const value = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const result = await scanUnrecordedPayPalPayments({ ...ctx, db: broken }, now, {
    notify,
    workspaceIds: [ws],
  })
  expect(result).toMatchObject({ incomplete: true, alerted: 0 })
  expect(result.failures[0]?.error).toContain('simulated database timeout')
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

it('订单接口 404（带顶层错误名或空响应体）：本站已判失败或未付款的订单算查过、没扣款，不计入失败、不告警', async () => {
  const standard = await seed(
    minutes(60),
    {
      order: 'COMPLETED',
      status: 404,
      body: {
        name: 'RESOURCE_NOT_FOUND',
        message: 'The specified resource does not exist.',
        details: [
          { issue: 'INVALID_RESOURCE_ID', description: 'Specified resource ID does not exist.' },
        ],
      },
    },
    'failed',
  )
  await seed(minutes(70), { order: 'COMPLETED', status: 404, empty: true }, 'pending')
  const result = await scan()
  expect(result).toMatchObject({ checked: 2, alerted: 0, failures: [] })
  expect(notices).toEqual([])
  expect(await alertedAudits(standard.purchaseId)).toHaveLength(0)
})

it('订单接口 500（明细里有 RESOURCE_NOT_FOUND）、401 仍算失败，记阶段、状态码与顶层错误名', async () => {
  const serverError = await seed(minutes(60), {
    order: 'COMPLETED',
    status: 500,
    body: {
      name: 'INTERNAL_SERVER_ERROR',
      message: 'An internal server error occurred.',
      details: [{ issue: 'RESOURCE_NOT_FOUND' }],
    },
  })
  const unauthorized = await seed(minutes(70), {
    order: 'COMPLETED',
    status: 401,
    body: {
      name: 'AUTHENTICATION_FAILURE',
      message: 'Authentication failed due to invalid authentication credentials.',
    },
  })
  const result = await scan()
  const byId = new Map(result.failures.map((failure) => [failure.targetId, failure]))
  expect(byId.get(serverError.purchaseId)).toEqual({
    targetId: serverError.purchaseId,
    stage: 'order',
    error: 'PayPal order lookup failed',
    statusCode: 500,
    errorName: 'INTERNAL_SERVER_ERROR',
  })
  expect(byId.get(unauthorized.purchaseId)).toEqual({
    targetId: unauthorized.purchaseId,
    stage: 'order',
    error: 'PayPal order lookup failed',
    statusCode: 401,
    errorName: 'AUTHENTICATION_FAILURE',
  })
})

it.each([
  [
    401,
    { error: 'invalid_client', error_description: 'Client Authentication failed' },
    'invalid_client',
  ],
  [404, {}, undefined],
])(
  '取访问令牌 %i：记成取令牌失败一类（不当作找不到订单），带状态码与标准错误名',
  async (status, body, name) => {
    tokenFailure = { status, body }
    const row = await seed(minutes(60), null, 'failed')
    const result = await scan()
    expect(result.failures).toEqual([
      {
        targetId: row.purchaseId,
        stage: 'token',
        error: 'PayPal access token request failed',
        statusCode: status,
        ...(name ? { errorName: name } : {}),
      },
    ])
    expect(requests.filter((request) => request.path !== '/v1/oauth2/token')).toEqual([])
  },
)

it('查订单的异常消息不进失败记录：含合成订单号、金额、付款人、令牌与密钥时只留固定文案', async () => {
  const secret =
    'sk_live_SYNTHETICSECRET123 access_token=SYNTHETICTOKEN payer@example.test 4321.99 USD'
  const row = await seed(minutes(60), {
    order: 'COMPLETED',
    raw: `{"id":"OSYNTHETICORDER","x":${secret}`,
  })
  const result = await scan()
  expect(result.failures).toEqual([
    { targetId: row.purchaseId, stage: 'order', error: 'PayPal order lookup failed' },
  ])
  const serialized = JSON.stringify(result.failures)
  for (const value of [
    'SYNTHETIC',
    'payer@example.test',
    '4321.99',
    'OSYNTHETICORDER',
    row.orderId,
  ])
    expect(serialized).not.toContain(value)
})
