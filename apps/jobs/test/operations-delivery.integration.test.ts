import { env } from 'cloudflare:workers'
import { auditLog, createDb } from '@xuanxue/db'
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
    const attempts = Promise.all([deliverOperations(db, event), deliverOperations(db, event)])
    // 第一条进入发送后再放行：没有加锁时第二条会在第一条写审计前也开始发送
    await entered.promise
    await new Promise((resolve) => setTimeout(resolve, 300))
    release.resolve()
    await attempts
    const audits = await cleanup
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'operations.sent.telegram'), eq(auditLog.targetId, key)))
    expect({ sent: send.mock.calls.length, audits: audits.length }).toEqual({ sent: 1, audits: 1 })
  } finally {
    vi.unstubAllGlobals()
    await cleanup.delete(auditLog).where(eq(auditLog.targetId, key))
  }
})
