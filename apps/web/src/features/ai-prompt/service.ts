import type { SiteId } from '@xuanxue/config'
import { aiPromptAnswer, type Database } from '@xuanxue/db'
import { AI_REFERRERS, type AiReferrer } from '@xuanxue/shared/ai-referrer'
import { and, count, desc, eq, gte, lt, sql } from 'drizzle-orm'
import { z } from 'zod'
import { ADMIN_MAX_OFFSET, ADMIN_PAGE_SIZE } from '../admin/list.ts'

/**
 * 全站每个 UTC 日最多收多少条。现有 IP 限流按运行实例计数、不精确，公开匿名写入要有总量上限。
 */
export const AI_PROMPT_DAILY_CAP = 300

/** 写入一条提问；当日已满时返回 false。先取事务锁再计数，并发时也不会超出上限。 */
export async function saveAiPrompt(
  db: Database,
  input: {
    site: SiteId
    source: AiReferrer
    prompt: string
    landingPath: string
    locale: string
  },
  dailyCap = AI_PROMPT_DAILY_CAP,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('ai-prompt-daily', 0))`)
    const [today] = await tx
      .select({ count: count() })
      .from(aiPromptAnswer)
      .where(gte(aiPromptAnswer.createdAt, sql`date_trunc('day', now(), 'UTC')`))
    if ((today?.count ?? 0) >= dailyCap) return false
    await tx.insert(aiPromptAnswer).values(input)
    return true
  })
}

export const aiPromptSearchSchema = z.object({
  offset: z.number().int().min(0).max(ADMIN_MAX_OFFSET).default(0),
  limit: z.number().int().min(1).max(ADMIN_PAGE_SIZE).default(ADMIN_PAGE_SIZE),
  source: z.enum(AI_REFERRERS).optional(),
  locale: z.string().max(16).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
})

/** 管理员 MCP 的只读列表：新的在前；总数与按来源计数和列表用同一组筛选 */
export async function listAiPrompts(db: Database, input: z.infer<typeof aiPromptSearchSchema>) {
  const { offset, limit, source, locale, from, to } = input
  const where = and(
    source ? eq(aiPromptAnswer.source, source) : undefined,
    locale ? eq(aiPromptAnswer.locale, locale) : undefined,
    from ? gte(aiPromptAnswer.createdAt, new Date(`${from}T00:00:00Z`)) : undefined,
    to
      ? lt(aiPromptAnswer.createdAt, new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000))
      : undefined,
  )
  const [rows, counts] = await Promise.all([
    db
      .select()
      .from(aiPromptAnswer)
      .where(where)
      .orderBy(desc(aiPromptAnswer.createdAt), desc(aiPromptAnswer.id))
      .offset(offset)
      .limit(limit),
    db
      .select({ source: aiPromptAnswer.source, count: count() })
      .from(aiPromptAnswer)
      .where(where)
      .groupBy(aiPromptAnswer.source),
  ])
  const bySource = Object.fromEntries(
    AI_REFERRERS.map((id) => [id, counts.find((row) => row.source === id)?.count ?? 0]),
  )
  const total = counts.reduce((sum, row) => sum + row.count, 0)
  return { rows, total, bySource, hasMore: offset + rows.length < total }
}
