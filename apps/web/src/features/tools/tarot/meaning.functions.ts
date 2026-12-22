import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { allTarots, loadContent } from '../../../server/content-store.ts'
import { publicRead } from '../../../server/public-read.ts'
import { templateConfig } from '../../../server/template-config.ts'
import { withoutNoindexAlternates } from '../../seo/noindex-families.ts'
import { meaningAlternates } from './meaning-routes.ts'
import { TAROT_LOCALES, tarotSite } from './routes.ts'

/** 只读取构建期可信正文；不存在的牌或语言不回退到另一语言。 */
export const getTarotMeaning = createServerFn({ method: 'GET' })
  .middleware([publicRead])
  .validator(
    z.object({
      slug: z.string().min(1).max(64),
      locale: z.enum(TAROT_LOCALES),
    }),
  )
  .handler(async ({ data }) => {
    if (!templateConfig.marketing.enabled) throw notFound()
    const entry = allTarots.find((item) => item.slug === data.slug && item.locale === data.locale)
    if (!entry) throw notFound()
    const page = await loadContent('allTarots', entry)
    // 页面 head 的 hreflang：去掉已设为 noindex 的语言版本（seo/noindex-families.ts），在服务端算好随数据下发，
    // 不让 noindex 配置进入首页脚本（牌义路由的 head 随路由表加载）
    const site = tarotSite(page.locale)
    const { alternates } = withoutNoindexAlternates(
      { locale: page.locale, alternates: meaningAlternates(page.slug, site) },
      site,
    )
    return { ...page, alternates: alternates ?? {} }
  })

export type TarotMeaningPage = Awaited<ReturnType<typeof getTarotMeaning>>
