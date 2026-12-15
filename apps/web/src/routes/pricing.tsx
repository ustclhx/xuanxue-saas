import { createFileRoute, notFound as featureNotFound, useRouter } from '@tanstack/react-router'
import { getMarketingPricingPage } from '../features/marketing/pricing.functions.ts'
import type { PublicPricingCatalog } from '../features/marketing/pricing-data.ts'
import { useLivePricing } from '../features/marketing/pricing-live.ts'
import { PricingPage } from '../features/marketing/pricing-page.tsx'
import { originFromMatches, pageHead, pageSite, staticPage } from '../features/seo/metadata.ts'
import { pricingData } from '../features/seo/structured-data.ts'
import { eastEnglishRouteData } from '../features/site/site.functions.ts'
import { getLocale } from '../paraglide/runtime.js'
import { templateConfig } from '../server/template-config.ts'

/** 详批未开放时积分包不出售，结构化数据与页面一致标为缺货 */
function sellableCatalog(
  catalog: PublicPricingCatalog,
  readings: readonly unknown[],
): PublicPricingCatalog {
  if (readings.length > 0) return catalog
  return { ...catalog, prices: catalog.prices.map((price) => ({ ...price, available: false })) }
}

export const Route = createFileRoute('/pricing')({
  beforeLoad: () => {
    if (!templateConfig.billing.enabled) throw featureNotFound()
  },
  loader: async ({ parentMatchPromise }) => {
    // 价格与详批出自同一次目录读取，避免一份正式、一份快照
    const [pricing, eastEn] = await Promise.all([
      getMarketingPricingPage({ data: { locale: getLocale() } }),
      // 东方站根路径英文（5b）的标题与描述按需加载
      eastEnglishRouteData(parentMatchPromise).then((data) => data?.eastEnPricingPage() ?? null),
    ])
    return { pricing, eastEn }
  },
  component: PricingRoute,
  head: ({ matches, loaderData }) => {
    // 东方站根路径英文（5b）：同一地址按站点取标题、描述与品牌（按需加载，见 eastEnglishPricing）；
    // 东方站英文页声明 site: 'east'，其余按语言的归属站点
    const page = loaderData?.eastEn ?? staticPage('/pricing', getLocale())
    const pricing = loaderData?.pricing
    return pageHead(
      page,
      originFromMatches(matches),
      // 目录未确认（构建快照、详批开放数据缺失）时可买状态与金额都未确认，不输出套餐报价（不能宣称缺货）
      pricing && !pricing.snapshot
        ? pricingData(
            sellableCatalog(pricing.catalog, pricing.readings),
            originFromMatches(matches),
            getLocale(),
            pageSite(page),
          )
        : [],
    )
  },
})

/** 快重读（cachedOnly）只查共享缓存，小时轮询正常读取 */
const readPricing = (cachedOnly: boolean, signal: AbortSignal) =>
  getMarketingPricingPage({ data: { locale: getLocale(), cachedOnly }, signal })

function PricingRoute() {
  const router = useRouter()
  const { catalog: pricing, status } = useLivePricing(Route.useLoaderData().pricing, readPricing)
  return (
    <PricingPage
      catalog={pricing.catalog}
      readings={pricing.readings}
      status={status}
      onRetry={() => void router.invalidate()}
    />
  )
}
