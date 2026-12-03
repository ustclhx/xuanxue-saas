import { auditLog, createDb } from '@xuanxue/db'
import { eq } from 'drizzle-orm'
import { afterAll, expect, it, vi } from 'vitest'
import { enqueueOperationOnce, OPERATIONS_ENQUEUED_ACTION } from './operations-outbox.ts'

const url = process.env.BILLING_TEST_DATABASE_URL
if (
  !url ||
  (!/^\/xuanxue_wt_[a-z0-9_]+$/.test(new URL(url).pathname) &&
    !(process.env.CI && new URL(url).pathname === '/xuanxue_ci'))
)
  throw new Error('Operations outbox tests require an isolated billing database')
const db = createDb({ connectionString: url })
const migrator = createDb({ connectionString: process.env.MIGRATION_DATABASE_URL ?? '' })
afterAll(async () => {
  await migrator.$client.end()
  await db.$client.end()
})

async function markers(targetId: string) {
  return migrator.select().from(auditLog).where(eq(auditLog.targetId, targetId))
}

it('enqueues one notice once even when the same alert is raised concurrently', async () => {
  const notice = { event: 'webhook.rejected', sourceId: `paypal:verify:${crypto.randomUUID()}` }
  const targetId = `${notice.event}:${notice.sourceId}`
  const send = vi.fn(async () => {
    // 发送期间让另外两次调用到达：没有加锁时它们也会看到「尚未入队」
    await new Promise((resolve) => setTimeout(resolve, 200))
  })
  try {
    const results = await Promise.all([
      enqueueOperationOnce(db, notice, send),
      enqueueOperationOnce(db, notice, send),
      enqueueOperationOnce(db, notice, send),
    ])
    expect(send).toHaveBeenCalledOnce()
    expect(results.filter(Boolean)).toHaveLength(1)
    expect((await markers(targetId)).map((row) => row.action)).toEqual([OPERATIONS_ENQUEUED_ACTION])
  } finally {
    await migrator.delete(auditLog).where(eq(auditLog.targetId, targetId))
  }
})

it('leaves no marker when sending fails so the next attempt retries', async () => {
  const notice = { event: 'payment.unrecorded', sourceId: crypto.randomUUID() }
  const targetId = `${notice.event}:${notice.sourceId}`
  try {
    await expect(
      enqueueOperationOnce(db, notice, async () => {
        throw new Error('queue unavailable')
      }),
    ).rejects.toThrow('queue unavailable')
    expect(await markers(targetId)).toEqual([])
    const send = vi.fn(async () => {})
    expect(await enqueueOperationOnce(db, notice, send)).toBe(true)
    expect(await enqueueOperationOnce(db, notice, send)).toBe(false)
    expect(send).toHaveBeenCalledOnce()
  } finally {
    await migrator.delete(auditLog).where(eq(auditLog.targetId, targetId))
  }
})
