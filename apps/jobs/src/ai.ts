// 由目标入口显式注册，避免加载中立 handlers 时给关闭 AI 的 Node 项目安装处理器。
import { chatHoldSweeper } from '@xuanxue/ai'
import { registerHoldSweeper } from '@xuanxue/billing'
import { reading, scoped } from '@xuanxue/db'
import { eq } from 'drizzle-orm'
import templateConfig from '../../../template.config.ts'

/**
 * 详批（reading 关联的回复）失败一律不扣积分：按任务类型判断，不看发起时检查点里的快照，
 * 发布前发起、发布后才由兜底处理器超时结算的在途详批也免扣。
 */
export async function readingFailedReplyRefund(
  tx: Parameters<typeof scoped>[0],
  message: { id: string; workspaceId: string },
): Promise<'all' | undefined> {
  const [row] = await scoped(tx, message.workspaceId)
    .select(reading, { where: eq(reading.messageId, message.id) })
    .limit(1)
  return row ? 'all' : undefined
}

export function registerAiHoldSweepers(features: { text: boolean }) {
  const dispose: (() => void)[] = []
  if (features.text)
    dispose.push(
      registerHoldSweeper(
        'ai_message',
        chatHoldSweeper({
          overage: templateConfig.billing.overage,
          failedReplyRefund: readingFailedReplyRefund,
        }),
      ),
    )
  return () => {
    for (const unregister of dispose) unregister()
  }
}
