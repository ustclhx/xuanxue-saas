import { createScheduledController } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it, vi } from 'vitest'
import { WORKSPACE_CLEANUP_CRON } from '../src/cron/workspace-cleanup.ts'
import worker from '../src/index.ts'

// 定时入口不传范围：各包集成测试并行共用一个库，真跑整组清理会删掉别的用例刚造的空间、AI 内容与后台确认。
// 本文件只验证入口路由与日志，清理函数照常运行但只处理空范围；后台确认清理没有范围选项，换成替身。
vi.mock('@xuanxue/auth', async (original) => {
  const actual = await original<typeof import('@xuanxue/auth')>()
  return {
    ...actual,
    cleanupExpiredWorkspaces: (
      ...[db, options]: Parameters<typeof actual.cleanupExpiredWorkspaces>
    ) => actual.cleanupExpiredWorkspaces(db, { ...options, workspaceIds: [] }),
    purgeDeletedUserAiContent: (
      ...[db, options]: Parameters<typeof actual.purgeDeletedUserAiContent>
    ) => actual.purgeDeletedUserAiContent(db, { ...options, userIds: [] }),
    purgeDeletedPersonalWorkspaceShareCards: (
      ...[db, cleanup, workspaceId, options]: Parameters<
        typeof actual.purgeDeletedPersonalWorkspaceShareCards
      >
    ) =>
      actual.purgeDeletedPersonalWorkspaceShareCards(db, cleanup, workspaceId, {
        ...options,
        workspaceIds: [],
      }),
  }
})
vi.mock('@xuanxue/db', async (original) => ({
  ...(await original<typeof import('@xuanxue/db')>()),
  cleanupAdminPendingActions: async () => ({ expired: 0, deleted: 0 }),
  cleanupAiPromptAnswers: async () => ({ deleted: 0 }),
}))

it('routes the daily cleanup cron to the retention job', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    // 同一触发会连带跑每日汇总：用固定的历史时刻，避免给其他包的测试留下昨天、前天的汇总行
    const scheduledTime = new Date('1985-01-15T03:00:00Z')
    await worker.scheduled(
      createScheduledController({ cron: WORKSPACE_CLEANUP_CRON, scheduledTime }),
      env,
    )
    expect(log.mock.calls.flat().join(' ')).toContain('cron.workspace-cleanup')
    expect(log.mock.calls.flat().join(' ')).toContain('cron.deleted-user-ai-cleanup')
  } finally {
    log.mockRestore()
  }
})
