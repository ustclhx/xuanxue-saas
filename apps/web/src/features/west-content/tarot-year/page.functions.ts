import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { CARD_MEANINGS, CARDS } from '@xuanxue/tarot'
import { z } from 'zod'
import { allTarotYears, type ContentEntry, loadContent } from '../../../server/content-store.ts'
import { publicRead } from '../../../server/public-read.ts'
import { templateConfig } from '../../../server/template-config.ts'
import { pageHead, type SeoPage } from '../../seo/metadata.ts'
import type { PageLink } from '../../seo/page-links.ts'
import { getPageLinks, getPublicPage } from '../../seo/pages.server.ts'
import { breadcrumbData, webApplicationData } from '../../seo/structured-data.ts'
import { BUILD_DATE, contentYear, withContentYear } from '../../tools/build-date.ts'
import { faqPageData } from '../../tools/numerology/seo.ts'
import { tarotIndexPath } from '../../tools/tarot/meaning-routes.ts'
import { tarotPath } from '../../tools/tarot/routes.ts'
import { PERSONAL_YEAR_PATHS } from '../personal-year/paths.ts'
import { YEARLY_FORECAST_PATHS } from '../yearly-forecast/paths.ts'
import { yearCardId } from './calc.ts'
import { TAROT_YEAR_LOCALES, TAROT_YEAR_PATHS, type TarotYearLocale } from './paths.ts'

export interface YearCard {
  /** 年度牌编号 1–22（22 为 The Fool） */
  readonly n: number
  readonly name: string
  readonly image: { readonly small: string; readonly large: string }
  readonly theme: string
  readonly summary: string
  readonly reading: string
}

export interface TarotYearPayload {
  readonly locale: TarotYearLocale
  readonly path: string
  readonly heading: string
  readonly lede: string
  /** 表单默认年份（构建期目标年份，12 月起为下一年） */
  readonly year: number
  readonly cards: readonly YearCard[]
  readonly sections: readonly { readonly title: string; readonly html: string }[]
  readonly faq: readonly { readonly q: string; readonly a: string }[]
  readonly breadcrumb: readonly PageLink[]
  readonly related: readonly PageLink[]
}

type Entry = ContentEntry<'allTarotYears'>

/** 纯计算部分（单测直接调用，不经 server function）：生成 SEO 与页面数据 */
export function tarotYearPage(
  locale: TarotYearLocale,
  entry: Pick<
    Entry,
    'title' | 'heading' | 'description' | 'lede' | 'cards' | 'faq' | 'sections' | 'og_title'
  >,
  links: { breadcrumb: readonly PageLink[]; titleOf: (path: string) => string },
  today: string = BUILD_DATE,
): { seo: SeoPage; payload: TarotYearPayload } {
  const year = (text: string) => withContentYear(text, today)
  const path = TAROT_YEAR_PATHS[locale]
  const related = [
    tarotPath('three-card', locale),
    tarotIndexPath(locale),
    PERSONAL_YEAR_PATHS[locale],
    YEARLY_FORECAST_PATHS[locale],
  ]
  return {
    seo: {
      path,
      locale,
      site: 'west',
      title: year(entry.title),
      ...(entry.og_title && { ogTitle: year(entry.og_title) }),
      description: year(entry.description),
      alternates: { ...TAROT_YEAR_PATHS },
    },
    payload: {
      locale,
      path,
      heading: entry.heading,
      lede: year(entry.lede),
      year: contentYear(today),
      cards: entry.cards.map((card) => {
        const id = yearCardId(card.n)
        const image = CARDS.find((item) => item.id === id)?.image
        const name = CARD_MEANINGS[locale][id]?.name
        if (!image || !name) throw new Error(`Unknown tarot card: ${id}`)
        return { ...card, name, image: { small: image.small, large: image.large } }
      }),
      sections: entry.sections,
      faq: entry.faq.map(({ q, a }) => ({ q: year(q), a: year(a) })),
      breadcrumb: links.breadcrumb,
      related: related.map((href) => ({ href, label: links.titleOf(href) })),
    },
  }
}

/** 页面数据（只在服务端执行）：不访问数据库与会话，页面构建期预渲染；生日只在浏览器里计算，不经这里。 */
export const getTarotYearPage = createServerFn({ method: 'GET' })
  .middleware([publicRead])
  .inputValidator(z.object({ locale: z.enum(TAROT_YEAR_LOCALES) }))
  .handler(async ({ data: { locale } }) => {
    if (!templateConfig.marketing.enabled) throw notFound()
    const found = allTarotYears.find((item) => item.locale === locale)
    if (!found) throw notFound()
    const { seo, payload } = tarotYearPage(locale, await loadContent('allTarotYears', found), {
      breadcrumb: getPageLinks(TAROT_YEAR_PATHS[locale], locale).breadcrumb,
      titleOf: (path) => {
        const page = getPublicPage(path, locale)
        return page?.titleMain ?? page?.title ?? path
      },
    })
    const head = pageHead(seo, '', [
      webApplicationData(seo, payload.heading, 'west'),
      breadcrumbData(
        [...payload.breadcrumb, { href: payload.path, label: payload.heading }].map((item) => ({
          name: item.label,
          path: item.href,
        })),
        locale,
        'west',
      ),
      faqPageData(payload.faq.map(({ q, a }) => ({ question: q, answer: a }))),
    ])
    return { head, content: payload }
  })
