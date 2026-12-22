// 服务端按需读取的内部数据（openspec web-worker-slim design 决策 1，tasks 2.3）。本文件归项目所有。
//
// 内容正文（server/content-store.ts 的 loadContent）与解锁邮件文案（features/readings/optin-email.ts）
// 在生产构建中不进 Worker 包，作为同一版本的内部静态资源发布在 `/_data/…`（scripts/content-split.ts 写出），
// 这里经 ASSETS 绑定按路径读取：隔离区内缓存（条数与字节数双上限，先进先出）、同一路径并发只读一次、
// 每次读取记一条 `content.read` 日志（ms、source: memory|assets、ok），失败抛 503 AppError。
// `vite dev` 与单元测试没有这些文件，读取方给出打包前的同一份数据（只换数据来源，缓存与日志相同）。
// 读取路径不访问数据库。
import { AppError } from '@xuanxue/shared'
import { log } from '@xuanxue/shared/log'
import { contentAssets } from './content-assets.ts'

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
  const text = await response.text()
  return { value: JSON.parse(text), bytes: text.length }
}

/**
 * 按路径读取内部数据的存储：缓存、并发去重、日志与失败处理；数据来源由调用方给出
 * （生产经 ASSETS，dev 与单元测试取打包前的同一份数据）。
 */
export function createDataStore(limits = CONTENT_CACHE_LIMITS) {
  const cache = new Map<string, Loaded>()
  const pending = new Map<string, Promise<unknown>>()
  let bytes = 0

  function remember(path: string, loaded: Loaded) {
    if (loaded.bytes > limits.bytes) return
    cache.set(path, loaded)
    bytes += loaded.bytes
    // 先进先出：超出条数或字节上限时淘汰最早写入的条目
    for (const [oldest, entry] of cache) {
      if (cache.size <= limits.entries && bytes <= limits.bytes) break
      cache.delete(oldest)
      bytes -= entry.bytes
    }
  }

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
    const inflight = pending.get(path)
    if (inflight) return inflight
    const promise = source().then(
      (loaded) => {
        pending.delete(path)
        remember(path, loaded)
        log.info('content.read', {
          collection: label,
          ms: performance.now() - started,
          source: 'assets',
          ok: true,
        })
        return loaded.value
      },
      (error: unknown) => {
        pending.delete(path)
        log.error('content.read', {
          collection: label,
          ms: performance.now() - started,
          source: 'assets',
          ok: false,
          error,
        })
        // 只让需要该数据的动态请求失败（5xx、no-store），不输出部分内容；预渲染页不经过这里
        throw new AppError('CONTENT_UNAVAILABLE', 'Content temporarily unavailable', {
          status: 503,
          cause: error,
        })
      },
    )
    pending.set(path, promise)
    return promise
  }

  return {
    read,
    /** 测试用：当前缓存的条数与字节数 */
    stats: () => ({ entries: cache.size, bytes }),
  }
}

// 无副作用标注：客户端产物不会因 *.functions.ts 的导入留下这个模块
const store = /* @__PURE__ */ createDataStore()

/** 打包前的同一份数据（dev 与单元测试的数据来源） */
async function bundled(value: unknown): Promise<Loaded> {
  return { value, bytes: JSON.stringify(value)?.length ?? 0 }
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
