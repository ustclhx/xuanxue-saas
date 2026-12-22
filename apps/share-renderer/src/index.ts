// 分享卡渲染 Worker（openspec web-worker-slim 决策 2）：只经 web 的服务绑定（SHARE_RENDERER）调用 `render`（fetch 固定 404），
// 没有路由、workers.dev 与预览地址。satori / resvg 与分享卡字体只在这里，不进 web 包。
import { WorkerEntrypoint } from 'cloudflare:workers'
import { ImageResponse } from 'cf-workers-og'
import { createShareCardRenderCore } from './core.ts'
import {
  CJK_FONT_FILE,
  LATIN_FONT_FILES,
  SHARE_CARD_FONT_PATH,
  type ShareCardRenderRequest,
  type ShareCardRenderResult,
  type ShareCardRenderService,
} from './protocol.ts'

export interface ShareRendererEnv {
  /** 字体静态资源（构建时从 apps/web/public/fonts/share-card/ 复制）；本地开发作为 web 的辅助 Worker 运行时没有。 */
  readonly ASSETS?: Fetcher
  /** 仅本地开发：没有 ASSETS 时从这个地址（web 开发服务器）读取同一批字体文件。 */
  readonly SHARE_CARD_FONT_ORIGIN?: string
}

/** ASSETS 只按路径匹配静态资源，主机名不参与。 */
const ASSETS_ORIGIN = 'https://assets.local'

async function fetchFont(env: ShareRendererEnv, file: string): Promise<ArrayBuffer> {
  const path = `${SHARE_CARD_FONT_PATH}${file}`
  let response: Response
  if (env.ASSETS) response = await env.ASSETS.fetch(new Request(`${ASSETS_ORIGIN}${path}`))
  else if (env.SHARE_CARD_FONT_ORIGIN)
    response = await fetch(new URL(path, env.SHARE_CARD_FONT_ORIGIN))
  else throw new Error('Share card fonts are not configured')
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`Share card font unavailable: ${path} ${response.status}`)
  }
  return response.arrayBuffer()
}

let core: ShareCardRenderService | undefined

/** 同一隔离区复用一个渲染核心，字体缓存与并发计数随之共享。模块顶层不读 env、不调用随机 API。 */
function renderCore(env: ShareRendererEnv): ShareCardRenderService {
  core ??= createShareCardRenderCore({
    engine: (element, options) =>
      ImageResponse.create(
        element as unknown as Parameters<typeof ImageResponse.create>[0],
        options,
      ),
    loadLatinFonts: () =>
      Promise.all(
        LATIN_FONT_FILES.map(async ({ file, weight }) => ({
          name: 'Inter',
          data: await fetchFont(env, file),
          weight,
          style: 'normal' as const,
        })),
      ),
    loadCjkFont: () => fetchFont(env, CJK_FONT_FILE),
    loadProjectFont: (file) => fetchFont(env, file),
  })
  return core
}

export default class ShareRenderer extends WorkerEntrypoint<ShareRendererEnv> {
  /**
   * 上传要求默认导出至少有一个平台认的处理函数（https://developers.cloudflare.com/workers/runtime-apis/handlers/）：
   * 只有自定义 RPC 方法时预发上传被拒（错误码 10068 "The uploaded script has no registered event handlers"），
   * dry-run 与本地都不报（官方 RPC 示例没写这条，以实测为准）。这个 Worker 没有路由与公开地址，fetch 只为满足它：
   * 一律 404、不缓存，不读请求、不渲染。check:worker-budget 在构建产物上核对这条。
   */
  override fetch(): Response {
    return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } })
  }

  render(request: ShareCardRenderRequest): Promise<ShareCardRenderResult> {
    return renderCore(this.env).render(request)
  }
}
