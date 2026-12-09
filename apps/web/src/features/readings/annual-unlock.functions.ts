import { createServerFn } from '@tanstack/react-start'
import { log } from '@xuanxue/shared/log'
import { z } from 'zod'
import { templateConfig } from '../../server/template-config.ts'
import { annualFallbackKind } from './annual-report.ts'
import { annualUnlockKindFor } from './annual-unlock.server.ts'
import { publicAvailabilityDeps } from './public-deps.server.ts'
import { viewerIsPlatformAdmin } from './viewer-admin.server.ts'

// 单独成文件：只有流年页会加载，不随 readings.functions.ts 进入首页入口的路由树
/**
 * 流年页解锁卡该挂哪种详批（annual-report-2027 design 决策 4）：`annual-east` 可用时返回它，
 * 关闭、未通过评测或读取失败时回退到 bazi-full（韩语 saju-full）。页面不写死，按此结果渲染 ReadingUnlock。
 */
export const getAnnualUnlockKind = createServerFn({ method: 'GET' })
  .validator(z.object({ locale: z.string().min(2).max(35) }))
  .handler(async ({ data }): Promise<{ kind: 'annual-east' | 'bazi-full' | 'saju-full' }> => {
    const fallback = { kind: annualFallbackKind(data.locale) }
    if (!templateConfig.billing.enabled || !templateConfig.ai.text.enabled) return fallback
    try {
      const kind = await annualUnlockKindFor(publicAvailabilityDeps(), data.locale, {
        adminPreview: await viewerIsPlatformAdmin(),
      })
      return { kind }
    } catch (error) {
      log.warn('readings.annual_kind_failed', { locale: data.locale, error })
      return fallback
    }
  })
