// Node 渲染器：字体从本地目录读取，satori / resvg 经 cf-workers-og 的 Node 入口。
// web 的构建期默认分享图（apps/web/scripts/og-images.ts）与单元测试使用，与 Worker 共用同一渲染核心。
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ImageResponse } from 'cf-workers-og/node'
import {
  createShareCardRenderCore,
  type ShareCardImageEngine,
  type ShareCardRenderCoreOptions,
} from './core.ts'
import { CJK_FONT_FILE, LATIN_FONT_FILES, type ShareCardRenderService } from './protocol.ts'

async function readArrayBuffer(path: string): Promise<ArrayBuffer> {
  const data = await readFile(path)
  // 传入独立的 ArrayBuffer：cf-workers-og 遇到视图会每次复制一份
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
}

/** cf-workers-og 的 Node 入口（与 Worker 入口同一份 satori / resvg）。 */
export const nodeImageEngine: ShareCardImageEngine = (element, options) =>
  ImageResponse.create(element as unknown as Parameters<typeof ImageResponse.create>[0], options)

/** 渲染核心的 Node 选项：字体从 `fontDir` 读取；web 的测试据此换引擎做对照渲染。 */
export function nodeRenderCoreOptions(fontDir: string): ShareCardRenderCoreOptions {
  return {
    engine: nodeImageEngine,
    loadLatinFonts: () =>
      Promise.all(
        LATIN_FONT_FILES.map(async ({ file, weight }) => ({
          name: 'Inter',
          data: await readArrayBuffer(join(fontDir, file)),
          weight,
          style: 'normal' as const,
        })),
      ),
    loadCjkFont: () => readArrayBuffer(join(fontDir, CJK_FONT_FILE)),
    // 文件名已由核心校验为不含路径分隔符，只能读取字体目录内的文件。
    loadProjectFont: (file) => readArrayBuffer(join(fontDir, file)),
  }
}

const renderers = new Map<string, ShareCardRenderService>()

/** `fontDir` 为分享卡字体目录（apps/web/public/fonts/share-card）；同一目录在进程内复用一个渲染器。 */
export function createNodeShareCardRenderer(fontDir: string): ShareCardRenderService {
  let renderer = renderers.get(fontDir)
  if (!renderer) {
    renderer = createShareCardRenderCore(nodeRenderCoreOptions(fontDir))
    renderers.set(fontDir, renderer)
  }
  return renderer
}
