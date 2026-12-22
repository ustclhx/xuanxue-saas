// 分享卡渲染的调用端：版式元素展开成只含原生标签的普通对象树，按文本算出字体计划，交给渲染服务取回 PNG。
// 渲染服务是 Workers 上的独立渲染 Worker（服务绑定 SHARE_RENDERER，openspec web-worker-slim 决策 2），
// 或构建期与测试用的 Node 渲染器（@xuanxue/share-renderer/node）；本模块不导入 satori / resvg 与字体。
import {
  SHARE_RENDER_VERSION,
  type ShareCardChild,
  type ShareCardFontPlan,
  type ShareCardNode,
  type ShareCardRenderService,
} from '@xuanxue/share-renderer/protocol'
import { AppError } from '@xuanxue/shared'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { projectFonts, type ResolvedShareCardFont } from './fonts.ts'
import { fallbackFontPlan } from './text.ts'

export interface ShareCardRenderer {
  /** 渲染 1200×630 PNG；渲染端忙时抛出 503 的 AppError（code 为 SHARE_CARD_BUSY）。 */
  render(element: ReactElement): Promise<Uint8Array>
}

export const SHARE_CARD_BUSY = 'SHARE_CARD_BUSY'
/** 渲染 Worker 出错、超时或不可达：同样按 503 + Retry-After 返回，让平台稍后重试。 */
export const SHARE_CARD_UNAVAILABLE = 'SHARE_CARD_UNAVAILABLE'
/** web 等待渲染 Worker 的上限（毫秒）；单张渲染实测几十到一百多毫秒，首次另需读取字体。 */
export const SHARE_CARD_RENDER_TIMEOUT_MS = 10_000

/** 收集元素树中的文本；函数组件会被调用一次以取得其输出的文字。 */
export function collectText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number' || typeof node === 'bigint')
    return String(node)
  if (Array.isArray(node)) return node.map(collectText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) {
    if (typeof node.type === 'function') {
      return collectText((node.type as (props: unknown) => ReactNode)(node.props))
    }
    return collectText(node.props.children)
  }
  return ''
}

/**
 * 展开成 satori 可直接渲染、又能经服务绑定传输的普通对象树：函数组件预先调用（与 satori 自己调用的结果相同，
 * 遍历方式同 collectText），原生标签保留 `{ type, props }`，子节点结构原样保留，由 satori 照常归一。
 * Fragment、Context 等非原生标签 satori 本身也不支持，直接报错。
 */
export function expandShareCardElement(node: ReactNode): ShareCardChild {
  if (node === null || node === undefined || typeof node === 'boolean') return node
  if (typeof node === 'string' || typeof node === 'number') return node
  if (typeof node === 'bigint') return String(node)
  if (Array.isArray(node)) return node.map(expandShareCardElement)
  if (isValidElement<{ children?: ReactNode }>(node)) {
    if (typeof node.type === 'function')
      return expandShareCardElement((node.type as (props: unknown) => ReactNode)(node.props))
    if (typeof node.type !== 'string')
      throw new TypeError('Share card layouts may only use native tags and function components')
    const { children, ...props } = node.props
    return {
      type: node.type,
      props:
        children === undefined ? props : { ...props, children: expandShareCardElement(children) },
    }
  }
  throw new TypeError('Unsupported share card node')
}

/** 本张卡片需要的字体：含 Inter Latin 子集之外的字符时加 Noto Sans SC，含项目登记文字时加对应项目字体。 */
export function shareCardFontPlan(
  element: ReactNode,
  fonts: readonly ResolvedShareCardFont[] = projectFonts,
): ShareCardFontPlan {
  const plan = fallbackFontPlan(collectText(element), fonts)
  return {
    cjk: plan.cjk,
    project: plan.project.map(({ name, file, weight }) => ({ name, file, weight })),
  }
}

function busy(): AppError {
  return new AppError(SHARE_CARD_BUSY, 'Share card renderer is busy', {
    status: 503,
    publicDetails: { retryAfter: 1 },
  })
}

/** 把渲染服务包成按 React 元素渲染的接口；`fonts` 默认为项目登记的回退字体，测试可传入夹具。 */
export function createShareCardRenderClient(
  service: ShareCardRenderService,
  fonts: readonly ResolvedShareCardFont[] = projectFonts,
): ShareCardRenderer {
  return {
    async render(element) {
      const tree = expandShareCardElement(element)
      if (!tree || typeof tree !== 'object' || Array.isArray(tree))
        throw new TypeError('Share card layout must render a single root element')
      const result = await service.render({
        version: SHARE_RENDER_VERSION,
        element: tree as ShareCardNode,
        fonts: shareCardFontPlan(element, fonts),
      })
      if (result.status === 'busy') throw busy()
      return result.png
    },
  }
}

/**
 * 经服务绑定调用渲染 Worker：等待上限 `timeoutMs`，超时、出错或不可达都抛 503 的 AppError
 * （SHARE_CARD_UNAVAILABLE），由卡片路由映射为 503 + Retry-After + no-store；忙时同样为 503（SHARE_CARD_BUSY）。
 * 版式展开与字体计划在调用前完成，版式自身的错误照常抛出。
 */
export function remoteShareCardRenderer(
  binding: ShareCardRenderService,
  timeoutMs = SHARE_CARD_RENDER_TIMEOUT_MS,
): ShareCardRenderer {
  return createShareCardRenderClient({
    async render(request) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Share card renderer timed out after ${timeoutMs} ms`)),
          timeoutMs,
        )
      })
      try {
        return await Promise.race([binding.render(request), timeout])
      } catch (error) {
        throw new AppError(SHARE_CARD_UNAVAILABLE, 'Share card renderer is unavailable', {
          status: 503,
          publicDetails: { retryAfter: 1 },
          cause: error,
        })
      } finally {
        clearTimeout(timer)
      }
    },
  })
}
