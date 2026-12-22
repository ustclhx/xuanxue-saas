// web 与分享卡渲染 Worker 之间的调用约定（openspec web-worker-slim 决策 2）。
// web 把版式展开成只含原生标签的普通对象树，连同字体计划经服务绑定交给渲染 Worker，拿回 PNG。
// 本文件只有类型与常量，web 可以放心导入，不会把渲染引擎带进 web 包。

/** 调用约定版本：渲染 Worker 只接受已知版本，改约定时加新版本并保留旧版本直到 web 全部换新。 */
export const SHARE_RENDER_VERSION = 1

export const SHARE_CARD_WIDTH = 1200
export const SHARE_CARD_HEIGHT = 630

/** satori 接受的普通对象元素：`type` 只能是原生标签名，函数组件须在 web 侧预先展开。 */
export interface ShareCardNode {
  readonly type: string
  readonly props: { readonly children?: ShareCardChild; readonly [prop: string]: unknown }
}

export type ShareCardChild =
  | ShareCardNode
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly ShareCardChild[]

/** 项目回退字体（share-cards.fonts.ts 登记）：渲染 Worker 按文件名从自己的静态资源读取。 */
export interface ShareCardFontRef {
  readonly name: string
  readonly file: string
  readonly weight: 400 | 600
}

/** 本张卡片需要的字体：西文 Inter 总是加载；`cjk` 为 true 时加 Noto Sans SC；项目字体排在最后。 */
export interface ShareCardFontPlan {
  readonly cjk: boolean
  readonly project: readonly ShareCardFontRef[]
}

export interface ShareCardRenderRequest {
  readonly version: number
  readonly element: ShareCardNode
  readonly fonts: ShareCardFontPlan
}

/** 忙（本实例并发已满）不是错误，返回 `busy` 由 web 映射为 503 + Retry-After；其余失败抛错。 */
export type ShareCardRenderResult =
  | { readonly status: 'ok'; readonly png: Uint8Array }
  | { readonly status: 'busy' }

/** 渲染 Worker 的服务绑定（RPC）与 Node 本地渲染器共用的接口。 */
export interface ShareCardRenderService {
  render(request: ShareCardRenderRequest): Promise<ShareCardRenderResult>
}

/** 字体文件位于渲染 Worker 静态资源（与 web 的 public/）的同一路径下。 */
export const SHARE_CARD_FONT_PATH = '/fonts/share-card/'
export const CJK_FONT_FILE = 'NotoSansSC-Regular.otf'
export const LATIN_FONT_FILES = [
  { file: 'inter-latin-400-normal.woff.bin', weight: 400 },
  { file: 'inter-latin-600-normal.woff.bin', weight: 600 },
] as const

/** 只允许字体目录下的单个文件名：读取时直接拼接它。 */
export const FONT_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:otf|ttf|woff)$/
