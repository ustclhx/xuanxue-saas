import { defaultStreamHandler } from '@tanstack/react-start/server'
import { isAdminUnavailable } from '../features/admin/unavailable.ts'
import { isContentUnavailable } from './content-unavailable.ts'

type StreamContext = Parameters<typeof defaultStreamHandler>[0]

/**
 * Cloudflare 与 Node 入口共用的 SSR 渲染：Router 的 loader 错误已经转换为 SSR 匹配状态，不会再从 fetch 抛出，
 * 这里逐个上报。后台鉴权读不出数据库（isAdminUnavailable）时页面是可重试的「服务暂时不可用」，
 * 状态码改为 503（框架对路由错误一律给 500）；它不是代码错误，入口守卫已记录，不再上报。
 * 内容正文读不出（CONTENT_UNAVAILABLE，server/internal-data.ts）同样是 503，并带 no-store，错误页不进任何缓存；
 * 它说明构建产物缺文件，照常上报。
 */
export async function renderPage(context: StreamContext, capture: (error: unknown) => void) {
  let unavailable = false
  let contentMissing = false
  for (const match of context.router.stores.matches.get()) {
    if (match.status !== 'error') continue
    if (isAdminUnavailable(match.error)) unavailable = true
    else {
      if (isContentUnavailable(match.error)) contentMissing = true
      capture(match.error)
    }
  }
  const result = await defaultStreamHandler(context)
  if (!unavailable && !contentMissing) return result
  // 结果可能是 Response，也可能是带流清理函数的 { response, dispose }：只换状态码，保留流与清理
  const with503 = (response: Response) => {
    const headers = new Headers(response.headers)
    if (contentMissing) headers.set('cache-control', 'no-store')
    return new Response(response.body, { status: 503, statusText: 'Service Unavailable', headers })
  }
  return result instanceof Response
    ? with503(result)
    : { ...result, response: with503(result.response) }
}
