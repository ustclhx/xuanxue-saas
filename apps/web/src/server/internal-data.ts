// 服务端按需读取的内部数据（openspec web-worker-slim design 决策 1，tasks 2.3）。本文件归项目所有。
//
// 内容正文（server/content-store.ts 的 loadContent）与解锁邮件文案（features/readings/optin-email.ts）
// 在生产构建中不进 Worker 包，作为同一版本的内部静态资源发布在 `/_data/…`（scripts/content-split.ts 写出），
// 这里经 ASSETS 绑定按路径读取：隔离区内只缓存读完的值（条数与 UTF-8 字节数双上限，先进先出）；
// 未完成的读取不跨请求共享——Workers 里一次 I/O 属于发起它的请求，那个请求先结束后，别的请求再等它会一直挂起，
// 所以并发的同一路径各读各的。每次读取记一条 `content.read` 日志（ms、source: memory|assets、ok），失败抛 503 AppError。
// `vite dev` 与单元测试没有这些文件，读取方给出打包前的同一份数据（只换数据来源，缓存与日志相同）。
// 读取路径不访问数据库。
import { AppError } from '@xuanxue/shared'
import { log } from '@xuanxue/shared/log'
import { contentAssets } from './content-assets.ts'
import { CONTENT_UNAVAILABLE } from './content-unavailable.ts'

/** 生产构建（scripts/content-split.ts 为 ssr 定义）中数据经 ASSETS 读取 */
const SPLIT = typeof __CONTENT_SPLIT__ !== 'undefined' && __CONTENT_SPLIT__

/** 隔离区内的缓存上限：条数与字节数双重限制，先进先出 */
export const CONTENT_CACHE_LIMITS = { entries: 400, bytes: 16 * 1024 * 1024 }

/** 线上 ASSETS 只按路径匹配静态资源，主机名不参与（与 share-card-renderer.ts 相同的写法） */
const ASSETS_ORIGIN = 'https://assets.local'

export interface Loaded {
  readonly value: unknown
  readonly bytes: number
}

/** 生产数据来源：经 ASSETS 读同一版本的内部静态资源 */
export async function readAsset(path: string): Promise<Loaded> {
  const assets = contentAssets()
  if (!assets) throw new Error('ASSETS binding unavailable')
  const response = await assets.fetch(new Request(`${ASSETS_ORIGIN}${path}`))
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`internal asset ${response.status}`)
  }
  const buffer = await response.arrayBuffer()
  return { value: JSON.parse(new TextDecoder().decode(buffer)), bytes: buffer.byteLength }
}

/**
 * 按路径读取内部数据的存储：缓存、日志与失败处理；数据来源由调用方给出
 * （生产经 ASSETS，dev 与单元测试取打包前的同一份数据）。
 */
export function createDataStore(limits = CONTENT_CACHE_LIMITS) {
  const cache = createFifoCache(limits)

  /** `label` 是日志里的集合或数据名（不含条目内容） */
  async function read(path: string, label: string, source: () => Promise<Loaded>) {
    const started = performance.now()
    const cached = cache.get(path)
    if (cached) {
      log.info('content.read', {
        collection: label,
        ms: performance.now() - started,
        source: 'memory',
        ok: true,
      })
      return cached.value
    }
    try {
      // 同一路径并发冷读时后完成的那次保留先写入的条目（同一版本内容相同），不重复计字节
      const loaded = cache.put(path, await source())
      log.info('content.read', {
        collection: label,
        ms: performance.now() - started,
        source: 'assets',
        ok: true,
      })
      return loaded.value
    } catch (error) {
      log.error('content.read', {
        collection: label,
        ms: performance.now() - started,
        source: 'assets',
        ok: false,
        error,
      })
      // 只让需要该数据的动态请求失败（5xx、no-store），不输出部分内容；预渲染页不经过这里
      throw new AppError(CONTENT_UNAVAILABLE, 'Content temporarily unavailable', {
        status: 503,
        cause: error,
      })
    }
  }

  return {
    read,
    /** 测试用：当前缓存的条数与字节数 */
    stats: cache.stats,
  }
}

/**
 * 先进先出缓存：字节计数只由 put（写入与淘汰）维护，恒等于当前各条目字节之和。
 * 已有同一键时保留现有条目、不再计费；超过字节上限的单条不缓存。
 */
export function createFifoCache(limits: { readonly entries: number; readonly bytes: number }) {
  const entries = new Map<string, Loaded>()
  let bytes = 0
  return {
    get: (key: string) => entries.get(key),
    put(key: string, loaded: Loaded): Loaded {
      const existing = entries.get(key)
      if (existing) return existing
      if (loaded.bytes > limits.bytes) return loaded
      entries.set(key, loaded)
      bytes += loaded.bytes
      // 超出条数或字节上限时淘汰最早写入的条目
      for (const [oldest, entry] of entries) {
        if (entries.size <= limits.entries && bytes <= limits.bytes) break
        entries.delete(oldest)
        bytes -= entry.bytes
      }
      return loaded
    },
    stats: () => ({
      entries: entries.size,
      bytes,
      /** 各条目字节之和（测试核对 bytes 恒等于它） */
      sum: [...entries.values()].reduce((total, entry) => total + entry.bytes, 0),
    }),
  }
}

// 无副作用标注：客户端产物不会因 *.functions.ts 的导入留下这个模块
const store = /* @__PURE__ */ createDataStore()

/** 打包前的同一份数据（dev 与单元测试的数据来源） */
async function bundled(value: unknown): Promise<Loaded> {
  return { value, bytes: new TextEncoder().encode(JSON.stringify(value) ?? '').byteLength }
}

/**
 * 读取一份内部数据：生产构建经 ASSETS 读 `path`，dev 与单元测试取 `local()`（打包前的同一份数据）。
 * 读取失败抛 503 AppError（CONTENT_UNAVAILABLE）。
 */
export async function loadInternalData<T>(
  path: string,
  label: string,
  local: () => T | Promise<T>,
): Promise<T> {
  const source = SPLIT ? () => readAsset(path) : async () => bundled(await local())
  return (await store.read(path, label, source)) as T
}
