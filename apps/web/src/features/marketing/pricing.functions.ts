import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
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

/** 公开定价页：价格与详批出自同一次目录读取（一次请求），详批为空时积分包暂停出售 */
export const getMarketingPricingPage = createServerFn({ method: 'GET' })
  .middleware([withBilling])
  .validator(z.object({ locale: z.string().min(2).max(35) }))
  .handler(async ({ data }) => {
    const { readMarketingPricingPage } = await import('./pricing.server.ts')
    const site = resolveSite(new URL(getRequest().url).host, templateConfig).id
    return readMarketingPricingPage(getWebRuntime(), site, data.locale)
  })
