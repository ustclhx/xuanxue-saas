import { auditLog, type Database } from '@xuanxue/db'
import { and, eq, sql } from 'drizzle-orm'

/** 已确认交给运营通知队列的标记；targetId 为 `<event>:<sourceId>`（与运营通知去重键相同） */
export const OPERATIONS_ENQUEUED_ACTION = 'operations.enqueued'

export interface OperationsNotice {
  event: string
  sourceId: string
  workspaceId?: string
  amount?: number
  currency?: string
}

/**
 * 同一告警只入队一次：按去重键取事务级咨询锁，确认没有入队标记后发送，发送成功才写标记。
 * 并发的调用者排队等锁，后到的看到标记即跳过；发送抛错时不写标记，调用方下次重试。
 * 返回 true 表示本次实际入队。
 */
export async function enqueueOperationOnce(
  db: Database,
  notice: OperationsNotice,
  send: (notice: OperationsNotice) => Promise<void>,
): Promise<boolean> {
  const targetId = `${notice.event}:${notice.sourceId}`
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`ops-enqueue:${targetId}`}, 0))`,
    )
    const [done] = await tx
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(and(eq(auditLog.action, OPERATIONS_ENQUEUED_ACTION), eq(auditLog.targetId, targetId)))
      .limit(1)
    if (done) return false
    await send(notice)
    await tx.insert(auditLog).values({
      action: OPERATIONS_ENQUEUED_ACTION,
      targetType: 'operations_event',
      targetId,
      ...(notice.workspaceId ? { workspaceId: notice.workspaceId } : {}),
    })
    return true
  })
}
