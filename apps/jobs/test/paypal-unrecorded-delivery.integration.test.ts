import { env } from 'cloudflare:workers'
import { type PaymentProvider, scanUnrecordedPayPalPayments } from '@xuanxue/billing'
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
import { eq, like } from 'drizzle-orm'
import { expect, it, vi } from 'vitest'
import { deliverOperations, parseOperationsMessage } from '../src/notifications/operations.ts'

// 运维 bot 渠道：只配通用 webhook（地址为假，fetch 被替换），不读真实设置
vi.mock('@xuanxue/db', async (original) => ({
  ...(await original<typeof import('@xuanxue/db')>()),
  getSetting: async (_context: unknown, key: string) =>
    key === 'operations.webhookUrl' ? 'https://ops-bot.example.com/hook' : '',
}))

it('delivers an unrecorded-order alert to the ops channel once per day, on two consecutive days', async () => {
  const db = createDb(env.HYPERDRIVE)
  const cleanup = createDb(env.HYPERDRIVE_MIGRATOR)
  const id = () => crypto.randomUUID()
  const [ws, uid, pid, pp, purchaseId] = [id(), id(), id(), id(), id()]
  const orderId = `O${purchaseId.replaceAll('-', '').toUpperCase()}`
  const day1 = new Date('2026-10-26T05:30:00Z')
  await db
    .insert(user)
    .values({ site: 'west', id: uid, name: 'Owner', email: `${uid}@test.example` })
  await db.insert(organization).values({ site: 'west', id: ws, name: 'Delivery', slug: ws })
  await db.insert(member).values({ id: id(), userId: uid, organizationId: ws, role: 'owner' })
  await db.insert(plan).values({
    id: pid,
    key: `pack-${pid}`,
    name: 'Single',
    type: 'credit_pack',
    credits: 50,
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
    amount: 299,
    currency: 'USD',
  })
  await db.insert(purchase).values({
    id: purchaseId,
    workspaceId: ws,
    userId: uid,
    planId: pid,
    planPriceId: pp,
    provider: 'paypal',
    providerOrderId: orderId,
    status: 'pending',
    amount: 299,
    currency: 'USD',
    createdAt: new Date(day1.getTime() - 3_600_000),
    updatedAt: new Date(day1.getTime() - 3_600_000),
  })
  // PayPal 一侧：已扣款（只读查询的替身）
  const paypal = {
    id: 'paypal',
    getOrder: async () => ({
      raw: {
        purchase_units: [
          {
            payments: {
              captures: [
                {
                  status: 'COMPLETED',
                  create_time: new Date(day1.getTime() - 1_800_000).toISOString(),
                },
              ],
            },
          },
        ],
      },
    }),
  } as unknown as PaymentProvider
  const queued: unknown[] = []
  const http = vi.fn(async () => new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', http)
  const runDay = async (at: Date) => {
    await scanUnrecordedPayPalPayments(
      { db, providers: { paypal }, enabledProviders: ['paypal'] },
      at,
      {
        // 与 jobs 入队同样的消息，再经实际的解析与渠道投递函数
        notify: async (notice) => {
          queued.push({ v: 1, operations: [notice] })
        },
        workspaceIds: [ws],
      },
    )
    for (const message of queued.splice(0)) {
      const parsed = parseOperationsMessage(message)
      expect(parsed).not.toBeNull()
      for (const event of parsed?.operations ?? []) await deliverOperations(db, event)
    }
  }
  try {
    await runDay(day1)
    // 同一天重跑：不再送达
    await runDay(new Date(day1.getTime() + 3_600_000))
    // 第二天仍未入账：再送达一次
    await runDay(new Date(day1.getTime() + 86_400_000))
    expect(http).toHaveBeenCalledTimes(2)
    const bodies = http.mock.calls.map((call) =>
      JSON.parse(String((call as unknown[])[1] && ((call as unknown[])[1] as RequestInit).body)),
    )
    expect(bodies.map((body) => [body.event, body.sourceId, body.orderId])).toEqual([
      ['payment.unrecorded', `${purchaseId}:2026-10-26`, purchaseId],
      ['payment.unrecorded', `${purchaseId}:2026-10-27`, purchaseId],
    ])
  } finally {
    vi.unstubAllGlobals()
    await cleanup.delete(auditLog).where(like(auditLog.targetId, `%${purchaseId}%`))
    await cleanup.delete(auditLog).where(eq(auditLog.workspaceId, ws))
    await cleanup.delete(purchase).where(eq(purchase.workspaceId, ws))
    await cleanup.delete(member).where(eq(member.organizationId, ws))
    await cleanup.delete(organization).where(eq(organization.id, ws))
    await cleanup.delete(user).where(eq(user.id, uid))
    await cleanup.delete(planPrice).where(eq(planPrice.planId, pid))
    await cleanup.delete(plan).where(eq(plan.id, pid))
  }
})
