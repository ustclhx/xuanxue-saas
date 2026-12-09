import { createServerFn } from '@tanstack/react-start'
import { log } from '@xuanxue/shared/log'
import { z } from 'zod'
import { templateConfig } from '../../server/template-config.ts'
import { type AnnualFallbackKind, type AnnualKind, annualFallbackKind } from './annual-report.ts'
import { annualUnlockKindFor } from './annual-unlock.server.ts'
import { publicAvailabilityDeps } from './public-deps.server.ts'
import { viewerIsPlatformAdmin } from './viewer-admin.server.ts'

// 单独成文件：只有流年页会加载，不随 readings.functions.ts 进入首页入口的路由树
/**
 * 年度报告页解锁卡该挂哪种详批（annual-report-2027 design 决策 4、7）：本站年度详批（东方站 `annual-east`、
 * 西方站 `annual-west`）可用时返回它，关闭、未通过评测或读取失败时回退到终身详批（东方站 bazi-full、韩语 saju-full；
 * 西方站 numerology-full）。en 两站都有页面，所以由页面传入站点。页面不写死，按此结果渲染 ReadingUnlock。
 */
export const getAnnualUnlockKind = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      locale: z.string().min(2).max(35),
      site: z.enum(['east', 'west']).default('east'),
    }),
  )
  .handler(async ({ data }): Promise<{ kind: AnnualKind | AnnualFallbackKind }> => {
    const fallback = { kind: annualFallbackKind(data.locale, data.site) }
    if (!templateConfig.billing.enabled || !templateConfig.ai.text.enabled) return fallback
    try {
      const kind = await annualUnlockKindFor(publicAvailabilityDeps(), data.locale, {
        adminPreview: await viewerIsPlatformAdmin(),
        site: data.site,
      })
      return { kind }
    } catch (error) {
      log.warn('readings.annual_kind_failed', { locale: data.locale, site: data.site, error })
      return fallback
    }
  })
