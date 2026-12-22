// 渲染核心（目标中立）：校验请求（形状与输入上限）、按字体计划组装字体并在实例内缓存、并发上限。
// 图片引擎与字体来源由目标注入（Workers：src/index.ts；Node：src/node.ts），本模块不导入 satori / resvg。
import {
  SHARE_CARD_HEIGHT,
  SHARE_CARD_WIDTH,
  type ShareCardFontPlan,
  type ShareCardNode,
  type ShareCardRenderRequest,
  type ShareCardRenderResult,
  type ShareCardRenderService,
  shareCardRequestProblem,
} from './protocol.ts'

export interface ShareCardFont {
  readonly name: string
  readonly data: ArrayBuffer
  readonly weight: 400 | 500 | 600 | 700
  readonly style: 'normal'
}

/** cf-workers-og 的 `ImageResponse.create`（Workers 或 Node 入口）。 */
export type ShareCardImageEngine = (
  element: ShareCardNode,
  options: { width: number; height: number; fonts: ShareCardFont[] },
) => Promise<Response>

/** 同一实例同时最多渲染的张数；超出时返回 busy。 */
export const SHARE_CARD_MAX_CONCURRENT = 2

export interface ShareCardRenderCoreOptions {
  readonly engine: ShareCardImageEngine
  /** 西文字体（Inter 400 / 600），首次渲染时读取一次。 */
  readonly loadLatinFonts: () => Promise<ShareCardFont[]> | ShareCardFont[]
  /** 完整 CJK 字体字节（Noto Sans SC，同时覆盖西里尔、希腊与扩展拉丁）；只在计划需要时调用，成功后实例内缓存。 */
  readonly loadCjkFont: () => Promise<ArrayBuffer>
  /** 读取项目回退字体（字体目录下的文件名）：只在计划列出时调用，同一文件成功后实例内缓存。 */
  readonly loadProjectFont: (file: string) => Promise<ArrayBuffer>
  readonly maxConcurrent?: number
}

export class UnsupportedShareCardRequest extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsupportedShareCardRequest'
  }
}

/** 形状与上限不合格时抛出（protocol.ts 的同一份契约）；在加载字体与判忙之前调用。 */
function assertRequest(request: ShareCardRenderRequest) {
  const problem = shareCardRequestProblem(request)
  if (problem) throw new UnsupportedShareCardRequest(`Share card request rejected: ${problem}`)
}

export function createShareCardRenderCore(
  options: ShareCardRenderCoreOptions,
): ShareCardRenderService {
  const maxConcurrent = options.maxConcurrent ?? SHARE_CARD_MAX_CONCURRENT
  let active = 0
  // 字体数组在实例内复用：西文与 CJK 各读取一次，之后每次渲染传入同一批 ArrayBuffer。
  let latin: Promise<ShareCardFont[]> | undefined
  let withCjk: Promise<ShareCardFont[]> | undefined

  const latinFonts = () => {
    latin ??= Promise.resolve(options.loadLatinFonts()).catch((error: unknown) => {
      latin = undefined
      throw error
    })
    return latin
  }
  const cjkFonts = () => {
    withCjk ??= Promise.all([latinFonts(), options.loadCjkFont()])
      .then(([fonts, data]) => [
        ...fonts,
        { name: 'Noto Sans SC', data, weight: 400 as const, style: 'normal' as const },
      ])
      .catch((error: unknown) => {
        // 读取失败不缓存，下一次请求重试
        withCjk = undefined
        throw error
      })
    return withCjk
  }

  // 项目字体按文件缓存字节，按所需组合缓存字体数组：同一组合每次传入同一批 ArrayBuffer。
  const projectData = new Map<string, Promise<ArrayBuffer>>()
  const combined = new Map<string, Promise<ShareCardFont[]>>()
  const projectFontData = (file: string) => {
    let data = projectData.get(file)
    if (!data) {
      data = options.loadProjectFont(file).catch((error: unknown) => {
        // 读取失败不缓存，下一次请求重试
        projectData.delete(file)
        throw error
      })
      projectData.set(file, data)
    }
    return data
  }
  const fontsFor = (plan: ShareCardFontPlan): Promise<ShareCardFont[]> => {
    const base = plan.cjk ? cjkFonts() : latinFonts()
    if (plan.project.length === 0) return base
    const key = [
      plan.cjk ? 'cjk' : 'latin',
      ...plan.project.map((font) => `${font.name}@${font.file}@${font.weight}`),
    ].join('|')
    let set = combined.get(key)
    if (!set) {
      // 项目字体排在 Inter 与 Noto Sans SC 之后，只补两者没有的字形
      set = Promise.all([
        base,
        ...plan.project.map(async (font) => ({
          name: font.name,
          data: await projectFontData(font.file),
          weight: font.weight,
          style: 'normal' as const,
        })),
      ])
        .then(([head, ...extra]) => [...head, ...extra])
        .catch((error: unknown) => {
          combined.delete(key)
          throw error
        })
      combined.set(key, set)
    }
    return set
  }

  return {
    async render(request): Promise<ShareCardRenderResult> {
      assertRequest(request)
      if (active >= maxConcurrent) return { status: 'busy' }
      active += 1
      try {
        const fonts = await fontsFor(request.fonts)
        const response = await options.engine(request.element, {
          width: SHARE_CARD_WIDTH,
          height: SHARE_CARD_HEIGHT,
          fonts,
        })
        if (!response.ok) throw new Error(`Share card render failed: ${response.status}`)
        return { status: 'ok', png: new Uint8Array(await response.arrayBuffer()) }
      } finally {
        active -= 1
      }
    },
  }
}
