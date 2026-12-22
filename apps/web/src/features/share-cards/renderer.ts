// 分享卡渲染的调用端：版式元素展开成只含原生标签的普通对象树，按文本算出字体计划，交给渲染服务取回 PNG。
// 渲染服务是 Workers 上的独立渲染 Worker（服务绑定 SHARE_RENDERER，openspec web-worker-slim 决策 2），
// 或构建期与测试用的 Node 渲染器（@xuanxue/share-renderer/node）；本模块不导入 satori / resvg 与字体。
import {
  SHARE_RENDER_VERSION,
  type ShareCardChild,
  type ShareCardFontPlan,
  type ShareCardNode,
  type ShareCardRenderService,
  shareCardRequestProblem,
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

/** satori 对 forwardRef 组件只调用其 render(props)（satori layout.ts 的 isForwardRefComponent）。 */
const FORWARD_REF = Symbol.for('react.forward_ref')
/**
 * satori 不认识的非字符串元素类型（Fragment、memo、Context 等）按无预设样式的普通容器排版：
 * 不调用组件、保留元素 props，子节点照常排版。`span` 不在 satori 的预设样式表里，也没有 div / img / svg 的特殊处理，
 * 两者排版与绘制结果相同；对照测试（share-card-renderer.test.tsx）逐字节守住这一点。
 */
const OPAQUE_ELEMENT_TAG = 'span'

/**
 * 按 satori 的语义展开成只含原生标签的普通对象树，供服务绑定传输：
 * 函数组件（含异步函数组件）与 forwardRef 先调用并等待结果，其余非字符串类型按普通容器保留 props；
 * 原生标签保留 `{ type, props }`，子节点结构原样保留，由 satori 照常归一。
 */
export async function expandShareCardElement(node: ReactNode): Promise<ShareCardChild> {
  if (node === null || node === undefined || typeof node === 'boolean') return node
  if (typeof node === 'string' || typeof node === 'number') return node
  if (typeof node === 'bigint') return String(node)
  if (Array.isArray(node)) return Promise.all(node.map(expandShareCardElement))
  if (isValidElement<Record<string, unknown> & { children?: ReactNode }>(node)) {
    const type = node.type as unknown
    if (typeof type === 'function') {
      if (/^class\s/.test(Function.prototype.toString.call(type)))
        throw new TypeError('Share card layouts do not support class components')
      return expandShareCardElement(await (type as (props: unknown) => ReactNode)(node.props))
    }
    if (
      type &&
      typeof type === 'object' &&
      (type as { $$typeof?: symbol }).$$typeof === FORWARD_REF
    )
      return expandShareCardElement(
        await (type as { render: (props: unknown) => ReactNode }).render(node.props),
      )
    const { children, ...props } = node.props
    return {
      type: typeof type === 'string' ? type : OPAQUE_ELEMENT_TAG,
      props:
        children === undefined
          ? props
          : { ...props, children: await expandShareCardElement(children) },
    }
  }
  throw new TypeError('Unsupported share card node')
}

/** 展开后对象树里的全部文本（与 collectText 对 React 元素的结果相同），用于字体计划。 */
function treeText(node: ShareCardChild): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(treeText).join('')
  return treeText((node as ShareCardNode).props.children)
}

/** 本张卡片需要的字体（按展开后的对象树）：含 Inter Latin 子集之外的字符时加 Noto Sans SC，含项目登记文字时加对应项目字体。 */
export function shareCardFontPlan(
  tree: ShareCardChild,
  fonts: readonly ResolvedShareCardFont[] = projectFonts,
): ShareCardFontPlan {
  const plan = fallbackFontPlan(treeText(tree), fonts)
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
      const tree = await expandShareCardElement(element)
      if (!tree || typeof tree !== 'object' || Array.isArray(tree))
        throw new TypeError('Share card layout must render a single root element')
      const request = {
        version: SHARE_RENDER_VERSION,
        element: tree as ShareCardNode,
        fonts: shareCardFontPlan(tree, fonts),
      }
      // 与渲染 Worker 同一份契约：版式超限在本地直接报错（500），不占用渲染槽
      const problem = shareCardRequestProblem(request)
      if (problem) throw new TypeError(`Share card layout exceeds the render contract: ${problem}`)
      const result = await service.render(request)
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
