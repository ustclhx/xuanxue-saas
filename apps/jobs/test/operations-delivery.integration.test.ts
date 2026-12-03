import { env } from 'cloudflare:workers'
import { auditLog, createDb, operationsDelivery } from '@xuanxue/db'
import { and, eq } from 'drizzle-orm'
import { expect, it, vi } from 'vitest'
import { deliverOperations } from '../src/notifications/operations.ts'

// 只配 Telegram 渠道（假地址，fetch 被替换），不读真实设置
vi.mock('@xuanxue/db', async (original) => ({
  ...(await original<typeof import('@xuanxue/db')>()),
  getSetting: async (_context: unknown, key: string) =>
    key === 'operations.telegramBotToken' || key === 'operations.telegramChatId' ? 'fixture' : '',
}))

// 手动控制先后的 Promise（测试的 lib 版本没有 Promise.withResolvers）
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

it('delivers one operations event once per channel when duplicate messages are consumed concurrently', async () => {
  const db = createDb(env.HYPERDRIVE)
  const cleanup = createDb(env.HYPERDRIVE_MIGRATOR)
  const event = { event: 'webhook.rejected' as const, sourceId: `race:${crypto.randomUUID()}` }
  const key = `${event.event}:${event.sourceId}`
  const entered = deferred()
  const release = deferred()
  const send = vi.fn(async () => {
    entered.resolve()
    await release.promise
    return Response.json({ ok: true })
  })
  vi.stubGlobal('fetch', send)
  try {
    const attempts = Promise.allSettled([
      deliverOperations(db, event),
      deliverOperations(db, event),
    ])
    // 第一条进入发送后再放行：没有加锁时第二条会在第一条写审计前也开始发送
    await entered.promise
    await new Promise((resolve) => setTimeout(resolve, 300))
    release.resolve()
    const results = await attempts
    // 一条发送成功；另一条看到租约未过，抛可重试错误交给队列稍后重试
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'OPERATIONS_DELIVERY_IN_FLIGHT', status: 503 },
    })
    // 队列重试时已发送，直接跳过
    await deliverOperations(db, event)
    const audits = await cleanup
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'operations.sent.telegram'), eq(auditLog.targetId, key)))
    expect({ sent: send.mock.calls.length, audits: audits.length }).toEqual({ sent: 1, audits: 1 })
  } finally {
    vi.unstubAllGlobals()
    await cleanup.delete(auditLog).where(eq(auditLog.targetId, key))
    await cleanup.delete(operationsDelivery).where(eq(operationsDelivery.key, `telegram:${key}`))
  }
})

it('releases the claim when a channel send fails so the queue retry can deliver', async () => {
  const db = createDb(env.HYPERDRIVE)
  const cleanup = createDb(env.HYPERDRIVE_MIGRATOR)
  const event = { event: 'payment.recovered' as const, sourceId: `retry:${crypto.randomUUID()}` }
  const key = `${event.event}:${event.sourceId}`
  const send = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValue(Response.json({ ok: true }))
  vi.stubGlobal('fetch', send)
  try {
    await expect(deliverOperations(db, event)).rejects.toMatchObject({ status: 503 })
    await deliverOperations(db, event)
    await deliverOperations(db, event)
    const [row] = await cleanup
      .select()
      .from(operationsDelivery)
      .where(eq(operationsDelivery.key, `telegram:${key}`))
    expect({ calls: send.mock.calls.length, status: row?.status, attempts: row?.attempts }).toEqual(
      {
        calls: 2,
        status: 'sent',
        attempts: 2,
      },
    )
  } finally {
    vi.unstubAllGlobals()
    await cleanup.delete(auditLog).where(eq(auditLog.targetId, key))
    await cleanup.delete(operationsDelivery).where(eq(operationsDelivery.key, `telegram:${key}`))
  }
})
