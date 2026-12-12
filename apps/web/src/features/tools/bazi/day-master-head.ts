import { m } from '../../../paraglide/messages.js'
import { pageHead, type SeoPage } from '../../seo/metadata.ts'
import { isNoindexPage } from '../../seo/noindex-families.ts'
import { breadcrumbData, webApplicationData } from '../../seo/structured-data.ts'
import { faqPageData } from '../numerology/seo.ts'
import { DAY_MASTER_PATHS, EASTERN_PAGES } from './eastern-routes.ts'

type DayMasterLocale = keyof typeof DAY_MASTER_PATHS

/**
 * 日干查询入口页的 head。路由的 loader / head 进入客户端入口，因此 routes/$slug.tsx 只在 loader 中按需
 * `import()` 本模块并把结果作为 loader 数据下发（同 east-en/route-data.ts），noindex 配置与本页文案不进首页包。
 * 收录开关是 seo/noindex-families.ts 的 `eastDayMaster.enabled`（当前为 false，已放开收录，四页互指
 * hreflang 且 x-default 为英文页，见 seo/metadata.ts alternateLinks；开启时 noindex、无 hreflang）。
 */
export function dayMasterHead(locale: string) {
  const path = DAY_MASTER_PATHS[locale as DayMasterLocale]
  const fullChart = EASTERN_PAGES.find((page) => page.id === 'bazi' && page.locale === locale)
  const page: SeoPage = {
    site: 'east',
    path,
    locale,
    title: m.day_master_seo_title(),
    description: m.day_master_description(),
    alternates: DAY_MASTER_PATHS,
    ...(isNoindexPage('east', locale, path) && { indexable: false }),
  }
  return pageHead(page, '', [
    webApplicationData(page, m.day_master_title(), 'east'),
    breadcrumbData(
      [
        { name: m.marketing_nav_home(), path: '/' },
        ...(fullChart ? [{ name: m.bazi_link_home(), path: `/${fullChart.slug}` }] : []),
        { name: m.day_master_title(), path },
      ],
      locale,
      'east',
    ),
    faqPageData([
      { question: m.day_master_faq_q1(), answer: m.day_master_faq_a1() },
      { question: m.day_master_faq_q2(), answer: m.day_master_faq_a2() },
      { question: m.day_master_faq_q3(), answer: m.day_master_faq_a3() },
    ]),
  ])
}
