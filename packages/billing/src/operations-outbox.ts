import { type Database, type OperationsOutbox, operationsOutbox } from '@xuanxue/db'
import { and, asc, eq, inArray, lte, or, sql } from 'drizzle-orm'
import { billingErrorMessage } from './errors.ts'
import type { WebhookTransaction } from './pipeline.ts'

/** 交给运营通知队列的一条告警：sourceId 与事件名组成确定的投递标识 `<event>:<sourceId>` */
export interface OperationsNotice {
  event: string
  sourceId: string
  workspaceId?: string
  amount?: number
  currency?: string
}

/** 每轮最多领取的待发数；领取租约；最多尝试次数（之后为终态 dead）；退避上限 */
export const OUTBOX_BATCH = 50
export const OUTBOX_LEASE_MS = 5 * 60_000
export const OUTBOX_MAX_ATTEMPTS = 20
const OUTBOX_MAX_BACKOFF_MS = 60 * 60_000

/** 在业务事务内登记待发告警；同一去重键只登记一次（之后重复登记什么也不做） */
export async function stageOperationsNotice(
  tx: WebhookTransaction | Database,
  notice: OperationsNotice,
) {
  await tx
    .insert(operationsOutbox)
    .values({
      dedupeKey: `${notice.event}:${notice.sourceId}`,
      event: notice.event,
      sourceId: notice.sourceId,
      workspaceId: notice.workspaceId ?? null,
      amount: notice.amount ?? null,
      currency: notice.currency ?? null,
    })
    .onConflictDoNothing({ target: operationsOutbox.dedupeKey })
}

export interface OutboxFlushResult {
  sent: number
  skipped: number
  /** 本轮失败（会退避重试）与转为终态 dead 的记录 */
  failed: { dedupeKey: string; error: string; dead: boolean }[]
}

/**
 * 投递待发告警：短事务领取（到期的 pending，或租约已过的 sending），在事务外逐条处理。
 * `stillRelevant` 返回 false 的改为 skipped（如订单已在别处完成入账）；发送成功改为 sent；
 * 失败按次数退避重试，达到上限改为 dead 并留在表中可查。入队是「至少一次」：发送成功但改状态失败时
 * 下一轮会再发，接收方按确定的投递标识 `<event>:<sourceId>` 去重。
 */
export async function flushOperationsOutbox(
  db: Database,
  now: Date,
  send: (notice: OperationsNotice) => Promise<void>,
  stillRelevant: (row: OperationsOutbox) => Promise<boolean> = async () => true,
  /**
   * 仅供测试：只领取这些空间的待发记录（与 cron.ts 的 CronScope 相同约定，scripts/check-cleanup-scope.mjs 检查）。
   * 生产调用不传，按全表领取。
   */
  scope: { workspaceIds?: readonly string[] } = {},
): Promise<OutboxFlushResult> {
  const result: OutboxFlushResult = { sent: 0, skipped: 0, failed: [] }
  const nowSql = sql`${now.toISOString()}::timestamptz`
  const claimed = await db.transaction(async (tx) => {
    const due = await tx
      .select({ id: operationsOutbox.id })
      .from(operationsOutbox)
      .where(
        and(
          or(
            // 从未尝试的立即可领；失败过的等退避到期
            and(
              eq(operationsOutbox.status, 'pending'),
              or(eq(operationsOutbox.attempts, 0), lte(operationsOutbox.nextAttemptAt, nowSql)),
            ),
            and(eq(operationsOutbox.status, 'sending'), lte(operationsOutbox.claimedUntil, nowSql)),
          ),
          scope.workspaceIds
            ? scope.workspaceIds.length
              ? inArray(operationsOutbox.workspaceId, [...scope.workspaceIds])
              : sql`false`
            : undefined,
        ),
      )
      .orderBy(asc(operationsOutbox.createdAt), asc(operationsOutbox.id))
      .limit(OUTBOX_BATCH)
      .for('update', { skipLocked: true })
    if (!due.length) return []
    return tx
      .update(operationsOutbox)
      .set({
        status: 'sending',
        claimedUntil: new Date(now.getTime() + OUTBOX_LEASE_MS),
        attempts: sql`${operationsOutbox.attempts} + 1`,
      })
      .where(
        inArray(
          operationsOutbox.id,
          due.map((row) => row.id),
        ),
      )
      .returning()
  })
  for (const row of claimed) {
    const finish = (values: Partial<typeof operationsOutbox.$inferInsert>) =>
      db
        .update(operationsOutbox)
        .set({ ...values, claimedUntil: null })
        .where(and(eq(operationsOutbox.id, row.id), eq(operationsOutbox.status, 'sending')))
    try {
      if (!(await stillRelevant(row))) {
        await finish({ status: 'skipped' })
        result.skipped++
        continue
      }
      await send({
        event: row.event,
        sourceId: row.sourceId,
        ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
        ...(row.amount === null ? {} : { amount: row.amount }),
        ...(row.currency === null ? {} : { currency: row.currency }),
      })
      await finish({ status: 'sent', lastError: null })
      result.sent++
    } catch (error) {
      const message = billingErrorMessage(error)
      const dead = row.attempts >= OUTBOX_MAX_ATTEMPTS
      const backoff = Math.min(OUTBOX_MAX_BACKOFF_MS, 60_000 * 2 ** Math.min(row.attempts, 10))
      await finish({
        status: dead ? 'dead' : 'pending',
        nextAttemptAt: new Date(now.getTime() + backoff),
        lastError: message,
      }).catch(() => undefined)
      result.failed.push({ dedupeKey: row.dedupeKey, error: message, dead })
    }
  }
  return result
}
