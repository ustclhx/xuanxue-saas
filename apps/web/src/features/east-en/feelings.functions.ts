import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { allTarotFeelings, loadContent } from '../../server/content-store.ts'
import { publicRead } from '../../server/public-read.ts'
import { templateConfig } from '../../server/template-config.ts'

/**
 * 东方站根路径英文的 as feelings 牌页正文（content/tarot-feelings/en，5b）：只读构建期正文，
 * 不存在的牌不回退到西方站英文牌义。
 */
export const getTarotFeelings = createServerFn({ method: 'GET' })
  .middleware([publicRead])
  .validator(z.object({ slug: z.string().min(1).max(64) }))
  .handler(async ({ data }) => {
    if (!templateConfig.marketing.enabled) throw notFound()
    const found = allTarotFeelings.find((entry) => entry.slug === data.slug)
    if (!found) throw notFound()
    const page = await loadContent('allTarotFeelings', found)
    return page
  })

export type TarotFeelingsPage = Awaited<ReturnType<typeof getTarotFeelings>>
