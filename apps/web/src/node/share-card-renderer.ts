// Node 渲染器（构建期默认分享图 scripts/og-images.ts 与测试）：与线上渲染 Worker 共用同一渲染核心
// （@xuanxue/share-renderer），字体从本地目录读取；版式展开与字体计划走与线上相同的调用端。
import { createNodeShareCardRenderer as createNodeRenderService } from '@xuanxue/share-renderer/node'
import {
  createShareCardRenderClient,
  type ShareCardRenderer,
} from '../features/share-cards/renderer.ts'

const renderers = new Map<string, ShareCardRenderer>()

/** `fontDir` 为 `public/fonts/share-card` 目录；同一目录在进程内复用一个渲染器。 */
export function createNodeShareCardRenderer(fontDir: string): ShareCardRenderer {
  let renderer = renderers.get(fontDir)
  if (!renderer) {
    renderer = createShareCardRenderClient(createNodeRenderService(fontDir))
    renderers.set(fontDir, renderer)
  }
  return renderer
}
