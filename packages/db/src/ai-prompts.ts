import { bulkJobOutcome, bulkJobSkipped, checkBulkJobTime } from '@xuanxue/shared/bulk-job'
import { and, asc, inArray, sql } from 'drizzle-orm'
import { bulkJobFloorSql, probeBulkJob } from './bulk-job.ts'
import type { Database } from './client.ts'
import { aiPromptAnswer } from './schema/ai-prompts.ts'

/** 接口每日最多写入 300 条（apps/web/src/features/ai-prompt/service.ts），每轮 500 条跟得上 */
export const AI_PROMPT_CLEANUP_CAP = 500
const MIN_RETENTION_MS = 86_400_000

/**
 * 隐私政策承诺保留 12 个月：往前数 12 个日历月（UTC），写入时间早于它才算到期。
 * 2 月 29 日往前没有同一天，取 2 月 28 日，不提前删除 3 月 1 日写入的记录。
 */
export function aiPromptCutoff(now: Date): Date {
  const cutoff = new Date(now)
  cutoff.setUTCFullYear(now.getUTCFullYear() - 1)
  if (cutoff.getUTCMonth() !== now.getUTCMonth()) cutoff.setUTCDate(0)
  return cutoff
}

/**
 * 删除写入时间早于「数据库时钟 − 12 个日历月」的 AI 引荐提问（openspec add-ai-referral-question），挂在现有 03:00 UTC
 * 触发器上。`ids` 与 `cap` 只供测试限定范围；写入时间早于下限的行不删除并告警。
 */
export async function cleanupAiPromptAnswers(
  db: Database,
  now = new Date(),
  { cap = AI_PROMPT_CLEANUP_CAP, ids }: { cap?: number; ids?: readonly string[] } = {},
) {
  const scope = ids ? inArray(aiPromptAnswer.id, [...ids]) : undefined
  const { dbNow, outOfRange } = await probeBulkJob(
    db,
    sql`select count(*) from ${aiPromptAnswer} where ${and(sql`${aiPromptAnswer.createdAt} < ${bulkJobFloorSql}`, scope)}`,
  )
  const cutoff = aiPromptCutoff(dbNow)
  const verdict = checkBulkJobTime({
    appNow: now,
    dbNow,
    cutoffs: [{ at: cutoff, minRetentionMs: MIN_RETENTION_MS }],
  })
  if (!verdict.ok) return { deleted: 0, guard: bulkJobSkipped(verdict.reason) }

  const due = db
    .select({ id: aiPromptAnswer.id })
    .from(aiPromptAnswer)
    .where(
      and(
        sql`${aiPromptAnswer.createdAt} >= ${bulkJobFloorSql}`,
        sql`${aiPromptAnswer.createdAt} < ${cutoff.toISOString()}::timestamptz`,
        scope,
      ),
    )
    .orderBy(asc(aiPromptAnswer.createdAt), asc(aiPromptAnswer.id))
    .limit(cap)
  const deleted = await db
    .delete(aiPromptAnswer)
    .where(inArray(aiPromptAnswer.id, due))
    .returning({ id: aiPromptAnswer.id })
  return {
    deleted: deleted.length,
    guard: bulkJobOutcome({ processed: deleted.length, cap, outOfRange }),
  }
}
