import { m } from '../../../paraglide/messages.js'
import { MarketingShell } from '../../marketing/marketing-shell.tsx'
import { pageHead } from '../../seo/metadata.ts'
import { breadcrumbData, webApplicationData } from '../../seo/structured-data.ts'
import { faqPageData } from '../../tools/numerology/seo.ts'
import { PlaceAttribution } from '../natal-chart/place-field.tsx'
import type { WestContentData, WestContentPayload } from '../route-data.ts'
import type { WestContentRoute } from '../routes.ts'
import type { YearlyForecastCopy } from './copy/types.ts'
import { YearlyForecastPage } from './page.tsx'
import {
  isYearlyForecastLocale,
  YEARLY_FORECAST_PATHS,
  type YearlyForecastLocale,
} from './paths.ts'

export interface YearlyForecastPayload {
  readonly locale: YearlyForecastLocale
  readonly copy: YearlyForecastCopy
}

// 每种语言的文案各成一个 chunk，loader 只加载当前语言（与页面数据一同序列化）
const copies = import.meta.glob<{ COPY: YearlyForecastCopy }>('./copy/{en,es}.ts')

export async function loadYearlyForecastCopy(
  locale: YearlyForecastLocale,
): Promise<YearlyForecastCopy> {
  const importCopy = copies[`./copy/${locale}.ts`]
  if (!importCopy) throw new Error(`Missing yearly-forecast copy: ${locale}`)
  return (await importCopy()).COPY
}

/**
 * head：canonical 自指，hreflang 由注册表 en、es 两个地址生成；结构化数据为 WebApplication、
 * 面包屑「Home › 2027 Astrology Predictions」与 FAQPage（与页面可见 FAQ 同一组文案）。页面不查数据库，构建期预渲染。
 */
export function yearlyForecastHead(payload: YearlyForecastPayload) {
  const { locale, copy } = payload
  const page = {
    site: 'west' as const,
    path: YEARLY_FORECAST_PATHS[locale],
    locale,
    title: copy.seo.title,
    description: copy.seo.description,
  }
  return pageHead(page, '', [
    webApplicationData(page, copy.h1, 'west'),
    breadcrumbData(
      [
        { name: m.marketing_nav_home(), path: '/' },
        { name: copy.crumb, path: page.path },
      ],
      locale,
      'west',
    ),
    faqPageData(copy.faq.map((item) => ({ question: item.q, answer: item.a }))),
  ])
}

export async function load(route: WestContentRoute): Promise<WestContentPayload | null> {
  if (!isYearlyForecastLocale(route.locale)) return null
  const payload: YearlyForecastPayload = {
    locale: route.locale,
    copy: await loadYearlyForecastCopy(route.locale),
  }
  return { head: yearlyForecastHead(payload), content: payload }
}

export function Page({ data }: { data: WestContentData }) {
  const payload = data.content as YearlyForecastPayload
  return (
    <MarketingShell>
      <YearlyForecastPage locale={payload.locale} copy={payload.copy} />
      <PlaceAttribution text={payload.copy.attribution} />
    </MarketingShell>
  )
}
