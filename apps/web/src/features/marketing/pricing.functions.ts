import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { log } from '@xuanxue/shared/log'
import { z } from 'zod'
import { withBilling } from '../../server/feature-gates.ts'
import { getWebRuntime } from '../../server/runtime.ts'
import { templateConfig } from '../../server/template-config.ts'
import { resolveSite } from '../site/site.ts'

export const getMarketingPricing = createServerFn({ method: 'GET' })
  .middleware([withBilling])
  .handler(async () => {
    const { readMarketingPricing } = await import('./pricing.server.ts')
    return readMarketingPricing(getWebRuntime())
  })

/** 公开定价页的详批价格（缓存目录，不等数据库）；返回空列表时积分包暂停出售 */
export const getMarketingReadingPricing = createServerFn({ method: 'GET' })
  .validator(z.object({ locale: z.string().min(2).max(35) }))
  .handler(async ({ data }) => {
    if (!templateConfig.billing.enabled || !templateConfig.ai.text.enabled) return { readings: [] }
    try {
      const { readMarketingReadingPricing } = await import('./pricing.server.ts')
      const site = resolveSite(new URL(getRequest().url).host, templateConfig).id
      return {
        readings: await readMarketingReadingPricing(getWebRuntime(), site, data.locale),
      }
    } catch (error) {
      log.warn('readings.pricing_failed', { error })
      return { readings: [] }
    }
  })
