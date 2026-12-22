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

/**
 * 渲染请求的输入上限：web 发送前与渲染 Worker 加载字体、判忙之前都用 `shareCardRequestProblem` 校验同一份。
 * 按现有最大样张留足余量（2026-12-22 实测：构建期紫微样例图 125 个元素、1457 个值、按 JSON 计约 27 KB、
 * 嵌套 13 层；分享卡默认与示例版式 14 个元素以内）；版式超限说明它本身需要截断或拆分。
 * 整棵对象树逐值计数，子节点与属性里的数组项、空值、布尔和嵌套容器都不例外。
 * - maxDepth：对象树嵌套层数（元素、子节点数组与属性里的对象都算一层）
 * - maxNodes：元素节点总数
 * - maxValues：对象树里全部值的个数（元素、数组、对象、文本、数字、空值、布尔各算一个）
 * - maxBytes：全部文本、属性名与数字的 UTF-8 字节，加上其余每个值（空值、布尔、数组、对象、元素）各 1 字节
 * - maxProjectFonts / maxFontNameBytes / maxFontFileBytes：项目字体的条数、族名长度与文件名长度
 */
export const SHARE_CARD_REQUEST_LIMITS = {
  maxDepth: 48,
  maxNodes: 1000,
  maxValues: 20_000,
  maxBytes: 256 * 1024,
  maxProjectFonts: 8,
  maxFontNameBytes: 64,
  maxFontFileBytes: 64,
} as const

const utf8 = new TextEncoder()
const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * 校验渲染请求的形状与上限，合格返回 null，否则返回一句英文说明（哪一项、实际值与上限）。
 * 只做计数，不调用引擎、不读字体；遇到第一处问题即返回。
 */
export function shareCardRequestProblem(
  request: unknown,
  limits: typeof SHARE_CARD_REQUEST_LIMITS = SHARE_CARD_REQUEST_LIMITS,
): string | null {
  if (!isPlainObject(request)) return 'request is not an object'
  if (request.version !== SHARE_RENDER_VERSION)
    return `unsupported render version ${String(request.version)}`
  const fonts = request.fonts
  if (!isPlainObject(fonts) || typeof fonts.cjk !== 'boolean' || !Array.isArray(fonts.project))
    return 'font plan is malformed'
  if (fonts.project.length > limits.maxProjectFonts)
    return `project fonts ${fonts.project.length} exceed ${limits.maxProjectFonts}`
  for (const font of fonts.project as unknown[]) {
    if (!isPlainObject(font)) return 'project font is malformed'
    const { name, file, weight } = font
    if (typeof name !== 'string' || name.trim() === '') return 'project font name is malformed'
    const nameBytes = utf8.encode(name).length
    if (nameBytes > limits.maxFontNameBytes)
      return `project font name ${nameBytes} bytes exceeds ${limits.maxFontNameBytes}`
    if (typeof file !== 'string' || !FONT_FILE_NAME.test(file) || file.includes('..'))
      return 'project font file is malformed'
    const fileBytes = utf8.encode(file).length
    if (fileBytes > limits.maxFontFileBytes)
      return `project font file ${fileBytes} bytes exceeds ${limits.maxFontFileBytes}`
    if (weight !== 400 && weight !== 600) return 'project font weight is malformed'
  }
  if (!isPlainObject(request.element)) return 'root element is malformed'

  let nodes = 0
  let values = 0
  let bytes = 0
  let problem: string | null = null
  const fail = (message: string) => {
    problem ??= message
    return false
  }
  const count = (text: string) => {
    bytes += utf8.encode(text).length
    return (
      bytes <= limits.maxBytes || fail(`text and props ${bytes}+ bytes exceed ${limits.maxBytes}`)
    )
  }
  // 每个值进门先计一次：深度、值个数，再按 1 字节计入总量（文本与数字另按实际字节计）
  const enter = (depth: number, value: unknown) => {
    if (depth > limits.maxDepth) return fail(`tree depth exceeds ${limits.maxDepth}`)
    values += 1
    if (values > limits.maxValues) return fail(`value count exceeds ${limits.maxValues}`)
    return typeof value === 'string' || typeof value === 'number' || count(' ')
  }

  // 属性值：原样交给引擎的样式等普通数据，只允许原始值、数组与普通对象
  const walkValue = (value: unknown, depth: number): boolean => {
    if (!enter(depth, value)) return false
    if (value === null || value === undefined || typeof value === 'boolean') return true
    if (typeof value === 'string') return count(value)
    if (typeof value === 'number') return count(String(value))
    if (Array.isArray(value)) return value.every((item) => walkValue(item, depth + 1))
    if (isPlainObject(value))
      return Object.entries(value).every(([key, item]) => count(key) && walkValue(item, depth + 1))
    return fail(`unsupported prop value of type ${typeof value}`)
  }
  // 子节点：文本、数字、空值、数组或元素 `{ type: 原生标签名, props: 普通对象 }`
  const walkChild = (child: unknown, depth: number): boolean => {
    if (!enter(depth, child)) return false
    if (child === null || child === undefined || typeof child === 'boolean') return true
    if (typeof child === 'string') return count(child)
    if (typeof child === 'number') return count(String(child))
    if (Array.isArray(child)) return child.every((item) => walkChild(item, depth + 1))
    if (!isPlainObject(child) || typeof child.type !== 'string' || child.type === '')
      return fail('element is malformed')
    if (!isPlainObject(child.props)) return fail(`element <${child.type}> props are malformed`)
    nodes += 1
    if (nodes > limits.maxNodes) return fail(`element count exceeds ${limits.maxNodes}`)
    if (!count(child.type)) return false
    return Object.entries(child.props).every(([key, value]) =>
      key === 'children' ? walkChild(value, depth + 1) : count(key) && walkValue(value, depth + 1),
    )
  }
  walkChild(request.element, 1)
  return problem as string | null
}
