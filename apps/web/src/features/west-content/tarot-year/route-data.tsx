import type { WestContentData, WestContentPayload } from '../route-data.ts'
import type { WestContentRoute } from '../routes.ts'
import { getTarotYearPage, type TarotYearPayload } from './page.functions.ts'
import { TarotYearPage } from './page.tsx'
import { isTarotYearLocale } from './paths.ts'

/** 西方内容分发（features/west-content/route-data.ts）的塔罗年度牌入口：本模块随该页按需加载 */
export async function load(route: WestContentRoute): Promise<WestContentPayload | null> {
  if (!isTarotYearLocale(route.locale)) return null
  return getTarotYearPage({ data: { locale: route.locale } })
}

export function Page({ data }: { data: WestContentData }) {
  return <TarotYearPage payload={data.content as TarotYearPayload} />
}
