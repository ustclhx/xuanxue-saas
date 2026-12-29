import { cleanupAiPromptAnswers } from '@xuanxue/db'
import type { DatabaseAccess, QueueProducer } from '@xuanxue/platform'
import { log } from '@xuanxue/shared/log'
import { reportBulkJob } from '../bulk-jobs.ts'

/** AI 引荐提问满 12 个月后删除（隐私政策的承诺），挂在 UTC 03:00 维护触发器上，不新增定时任务 */
export async function runAiPromptsCleanup(context: {
  db: DatabaseAccess
  eventsQueue?: QueueProducer<unknown>
}) {
  const { guard, ...result } = await cleanupAiPromptAnswers(context.db.business())
  log.info('cron.ai-prompts-cleanup', result)
  await reportBulkJob('ai-prompts-cleanup', guard, context.eventsQueue)
}
