import { createIsomorphicFn } from '@tanstack/react-start'
import { isSharePath } from '@xuanxue/shared/route-path'
import { requestedPath } from '../../server/request-path.server.ts'

/**
 * pvuv 头部配置按哪个路径判断：服务端用访客实际请求的路径（守卫改写成 404 的应用区地址、没有对应页面的 `/s/…`
 * 只匹配根路由，路由给的路径是 `/`，不能用它判断）；拿不到时（预渲染等不经入口的渲染）退回路由路径。
 * 浏览器用地址栏路径，与加载门禁（pvuv.ts）看的是同一个地址。
 */
export const pvuvPagePath = createIsomorphicFn()
  .server((routePath: string) => requestedPath() ?? routePath)
  .client((_routePath: string) => window.location.pathname)

/**
 * 这份文档（一次整页加载）到过分享页：在分享页打开，或站内后退回到分享页。服务端只看本次请求的路径。
 * 浏览器记在 window 上，整页加载才清掉：自己读地址的脚本（Cloudflare、Clarity、PostHog）到过分享页后都不再启动，
 * 它们先前记下的分享地址会随之后的上报发出。Cloudflare 的守门代码（head.ts）也读这个标记。
 */
export const documentSawSharePage = createIsomorphicFn()
  .server((routePath: string) => isSharePath(requestedPath() ?? routePath))
  .client((_routePath: string) => {
    const page = window as Window & { __sawSharePage?: boolean }
    page.__sawSharePage ||= isSharePath(window.location.pathname)
    return page.__sawSharePage
  })
