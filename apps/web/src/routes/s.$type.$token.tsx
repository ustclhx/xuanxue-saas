import { createFileRoute } from '@tanstack/react-router'
import { siteTitle } from '../features/seo/site-title.ts'
import { getSharePage } from '../features/share-cards/page.functions.ts'
import { SharePage, SharePageGone } from '../features/share-cards/share-page.tsx'
import { withShareTitle } from '../features/share-cards/share-title.ts'

// 分享页不进索引、但跟随页内链接（openspec seo-fix-tdk-links 决策 2）；robots.txt 不变
const noindex = { name: 'robots', content: 'noindex, follow' }

/** 通用分享页（openspec add-og-images design 第 8 条）；不预渲染、不进站点地图与 llms.txt。 */
export const Route = createFileRoute('/s/$type/$token')({
  server: {
    handlers: {
      // 渲染前完成查找与限流；分享模块按需加载，不进入客户端包。
      GET: async ({ request, params, next }) =>
        (await import('../features/share-cards/page.server.ts')).handleSharePageRequest({
          request,
          params,
          next,
        }),
    },
  },
  loader: ({ params }) => getSharePage({ data: { type: params.type, token: params.token } }),
  head: ({ loaderData, matches }) => {
    if (loaderData?.status !== 'ok') return { meta: [noindex] }
    // 浏览器标题与社交预览标题同一个：按当前站点加站名，超过显示宽度时只用页面标题
    const title = siteTitle(loaderData.title, matches)
    return { meta: [{ title }, ...withShareTitle(loaderData.meta, title)] }
  },
  component: SharePageRoute,
  notFoundComponent: ({ data }) => (
    <SharePageGone
      reason={
        (data as { reason?: string } | undefined)?.reason === 'expired' ? 'expired' : 'not-found'
      }
    />
  ),
})

function SharePageRoute() {
  const view = Route.useLoaderData()
  if (!view) return null
  return view.status === 'ok' ? <SharePage view={view} /> : <SharePageGone reason={view.status} />
}
