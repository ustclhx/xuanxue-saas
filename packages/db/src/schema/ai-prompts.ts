import { newId } from '@xuanxue/shared'
import { sql } from 'drizzle-orm'
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { siteCheck, siteColumn } from './site.ts'

/** 与 `@xuanxue/shared/ai-referrer` 的 AI_REFERRERS 一致（那个入口用到浏览器全局类型，db 不引用）；写入处的类型会核对 */
const AI_PROMPT_SOURCES = ['chatgpt', 'perplexity', 'claude'] as const

/**
 * AI 引荐访客自愿填写的提问（openspec add-ai-referral-question）。匿名数据：不加账号、IP、设备等任何可识别个人的列，
 * 隐私政策据此写明无法按账号查找。保留 12 个月，由每日 `ai-prompts-cleanup` 清理。
 */
export const aiPromptAnswer = pgTable(
  'ai_prompt_answer',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    site: siteColumn(),
    source: text('source', { enum: AI_PROMPT_SOURCES }).notNull(),
    prompt: text('prompt').notNull(),
    landingPath: text('landing_path').notNull(),
    locale: text('locale').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('ai_prompt_answer_created_at_idx').on(t.createdAt),
    siteCheck('ai_prompt_answer_site_check', t.site),
    check(
      'ai_prompt_answer_source_check',
      sql`${t.source} in (${sql.raw(AI_PROMPT_SOURCES.map((id) => `'${id}'`).join(', '))})`,
    ),
    check('ai_prompt_answer_prompt_check', sql`char_length(${t.prompt}) between 1 and 500`),
    check('ai_prompt_answer_landing_path_check', sql`char_length(${t.landingPath}) <= 200`),
    check('ai_prompt_answer_locale_check', sql`char_length(${t.locale}) <= 16`),
  ],
)
