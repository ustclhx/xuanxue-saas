import { env } from 'cloudflare:workers'
import { auditLog, createDb } from '@xuanxue/db'
import { eq } from 'drizzle-orm'
import { expect, it, vi } from 'vitest'
import { deliverOperations, OPERATIONS_CLAIM_LEASE_MS } from '../src/notifications/operations.ts'

// 只配 Telegram 渠道（fetch 被替换），不读真实设置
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

it('sends one event once per channel when duplicate messages are consumed at the same time', async () => {
  const db = createDb(env.HYPERDRIVE)
  const cleanup = createDb(env.HYPERDRIVE_MIGRATOR)
  const event = { event: 'payment.unrecorded' as const, sourceId: `race-${crypto.randomUUID()}` }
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
    // 第一条进入发送后再放行：另一条此时已看到租约
    await entered.promise
    await new Promise((resolve) => setTimeout(resolve, 300))
    release.resolve()
    const results = await attempts
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'OPERATIONS_DELIVERY_IN_FLIGHT', status: 503 },
    })
    // 队列稍后重试那条：已发送，直接跳过
    await deliverOperations(db, event)
    expect(send).toHaveBeenCalledTimes(1)
  } finally {
    vi.unstubAllGlobals()
    await cleanup.delete(auditLog).where(eq(auditLog.targetId, key))
  }
})

it('releases the claim when a channel send fails so the queue retry can send right away', async () => {
  const db = createDb(env.HYPERDRIVE)
  const cleanup = createDb(env.HYPERDRIVE_MIGRATOR)
  const event = { event: 'payment.unrecorded' as const, sourceId: `retry-${crypto.randomUUID()}` }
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
    expect(send).toHaveBeenCalledTimes(2)
  } finally {
    vi.unstubAllGlobals()
    await cleanup.delete(auditLog).where(eq(auditLog.targetId, key))
  }
})

it('lets another consumer take over a claim whose holder stopped without releasing it', async () => {
  const db = createDb(env.HYPERDRIVE)
  const cleanup = createDb(env.HYPERDRIVE_MIGRATOR)
  const event = { event: 'payment.unrecorded' as const, sourceId: `stale-${crypto.randomUUID()}` }
  const key = `${event.event}:${event.sourceId}`
  // 持有者领取后中断（没有发送、没有释放）
  await db
    .insert(auditLog)
    .values({ action: 'operations.claim.telegram', targetType: 'operations_event', targetId: key })
  const send = vi.fn().mockResolvedValue(Response.json({ ok: true }))
  vi.stubGlobal('fetch', send)
  const realNow = Date.now
  try {
    await expect(deliverOperations(db, event)).rejects.toMatchObject({
      code: 'OPERATIONS_DELIVERY_IN_FLIGHT',
    })
    Date.now = () => realNow() + OPERATIONS_CLAIM_LEASE_MS + 1_000
    await deliverOperations(db, event)
    expect(send).toHaveBeenCalledTimes(1)
  } finally {
    Date.now = realNow
    vi.unstubAllGlobals()
    await cleanup.delete(auditLog).where(eq(auditLog.targetId, key))
  }
})
