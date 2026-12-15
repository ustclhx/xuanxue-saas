import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { z } from 'zod'
import { withBilling } from '../../server/feature-gates.ts'
import { publicRead } from '../../server/public-read.ts'
import { getWebRuntime } from '../../server/runtime.ts'
import { templateConfig } from '../../server/template-config.ts'
import { resolveSite } from '../site/site.ts'

/**
 * 公开定价目录。`cachedOnly: true` 用于冷缓存首访水合后的快重读：只查内存与共享缓存，不调度读库，
 * 重读次数再多也不唤醒数据库（docs/runbooks/production-neon.md §4）。
 */
export const getMarketingPricing = createServerFn({ method: 'GET' })
  .middleware([publicRead, withBilling])
  .inputValidator((input: { cachedOnly?: boolean } | undefined) => ({
    cachedOnly: input?.cachedOnly === true,
  }))
  .handler(async ({ data }) => {
    const { readMarketingPricing } = await import('./pricing.server.ts')
    return readMarketingPricing(getWebRuntime(), data)
  })

/**
 * 公开定价页：价格与详批出自同一次目录读取（一次请求），详批为空时积分包暂停出售。
 * `cachedOnly` 同 getMarketingPricing：水合后的快重读只查内存与共享缓存。
 */
export const getMarketingPricingPage = createServerFn({ method: 'GET' })
  .middleware([publicRead, withBilling])
  .validator(z.object({ locale: z.string().min(2).max(35), cachedOnly: z.boolean().optional() }))
  .handler(async ({ data }) => {
    const { readMarketingPricingPage } = await import('./pricing.server.ts')
    const site = resolveSite(new URL(getRequest().url).host, templateConfig).id
    return readMarketingPricingPage(getWebRuntime(), site, data.locale, {
      cachedOnly: data.cachedOnly === true,
    })
  })
