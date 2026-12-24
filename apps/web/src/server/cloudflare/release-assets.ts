import { log } from '@xuanxue/shared/log'

/**
 * 带内容指纹的构建文件名；与发版时另存的范围一致（scripts/deploy/release-assets.mjs 的同名常量）。
 * 文件名含中日韩文字，所以只排除路径分隔符、`%` 与控制字符，source map 不算。
 */
export const RELEASE_ASSET_NAME = /^[^/\\%\p{Cc}]+-[A-Za-z0-9_-]{8}\.(?!map$)[A-Za-z0-9]+$/u

const DIRECTORY = '/assets/'
/** 从找对象到读完正文的总时限，超过就当没有：页面等脚本，不能一直挂着 */
const TIMEOUT_MS = 2000
/** 单个文件上限；上传时同样核对（scripts/deploy/release-assets.mjs 的同名常量） */
export const MAX_RELEASE_ASSET_BYTES = 1024 * 1024
/** 每个实例同时在途的桶读取上限：一个页面可能同时缺几十个脚本，连同单文件上限，最多占 64 MB 内存 */
export const MAX_IN_FLIGHT = 64
const LOG_INTERVAL_MS = 60_000

interface Asset {
  readonly body: ArrayBuffer | null
  readonly contentType: string
  readonly etag: string
}
interface Read {
  readonly startedAt: number
  readonly asset: Promise<Asset | null>
}
type Context = Pick<ExecutionContext, 'waitUntil'>

/** `/assets/<带指纹的文件名>` 对应的对象键；其他地址返回 null，读不到桶里别的东西 */
export function releaseAssetKey(pathname: string): string | null {
  if (!pathname.startsWith(DIRECTORY)) return null
  try {
    const name = decodeURIComponent(pathname.slice(DIRECTORY.length))
    return RELEASE_ASSET_NAME.test(name) ? `assets/${name}` : null
  } catch {
    return null
  }
}

/** 本实例在途的桶读取，同名并发请求共用一次 */
const inFlight = new Map<string, Read>()
let lastLogAt = Number.NEGATIVE_INFINITY
let unlogged = 0

/** 公开地址能反复触发失败，日志不能跟着请求数涨：每个实例每分钟最多一条，带上期间没记的条数 */
function logFailure(error: unknown) {
  const now = Date.now()
  if (now - lastLogAt < LOG_INTERVAL_MS) {
    unlogged += 1
    return
  }
  log.warn('release_assets.read_failed', { error, unlogged })
  lastLogAt = now
  unlogged = 0
}

/** 时限内没有结果就抛出 */
async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('release asset bucket timed out')), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** 完整读入内存后才算取到：正文读到一半出错时还来得及回 404，不会把残缺的脚本交给浏览器缓存一年 */
async function readObject(bucket: R2Bucket, key: string, head: boolean): Promise<Asset | null> {
  const object = head ? await bucket.head(key) : await bucket.get(key)
  const contentType = object?.httpMetadata?.contentType
  if (!object || !contentType) return null
  if (object.size > MAX_RELEASE_ASSET_BYTES) throw new Error('release asset is too large')
  const body = head ? null : await (object as R2ObjectBody).arrayBuffer()
  if (body && body.byteLength !== object.size) throw new Error('release asset is incomplete')
  return { body, contentType, etag: object.httpEtag }
}

/** 加入在途的同名读取，或新开一次；已到上限返回 null */
function startRead(
  bucket: R2Bucket,
  key: string,
  head: boolean,
  ctx: Context | undefined,
  timeoutMs: number,
): Promise<Asset | null> | null {
  const now = Date.now()
  // 发起请求被中断时，它的读取可能永远没有结果；超过时限的不再占名额，也不再给别人共用
  for (const [name, read] of inFlight) if (now - read.startedAt > timeoutMs) inFlight.delete(name)
  const id = `${head ? 'HEAD' : 'GET'} ${key}`
  const existing = inFlight.get(id)
  if (existing) return existing.asset
  if (inFlight.size >= MAX_IN_FLIGHT) return null
  const asset = within(readObject(bucket, key, head), timeoutMs)
    .catch((error) => {
      logFailure(error)
      return null
    })
    .finally(() => {
      if (inFlight.get(id)?.asset === asset) inFlight.delete(id)
    })
  inFlight.set(id, { startedAt: now, asset })
  // 发起的访客先断开时，读取继续到时限为止，共用它的其他请求照常拿到结果
  ctx?.waitUntil(asset)
  return asset
}

/**
 * 本版没有的构建文件，从发版时另存的私有桶里取（scripts/deploy/release-assets.mjs）：发版后约一分钟新旧版本混用，
 * 新页面的脚本可能落到旧版本，旧页面的脚本可能落到新版本。没有绑定、桶里没有（本地总是空的）、桶报错、没在时限内
 * 读完或在途读取已到上限都返回 null，由调用方回不缓存的 404。
 */
export async function releaseAsset(
  request: Request,
  bucket: R2Bucket | undefined,
  ctx?: Context,
  timeoutMs = TIMEOUT_MS,
): Promise<Response | null> {
  if (!bucket || (request.method !== 'GET' && request.method !== 'HEAD')) return null
  const key = releaseAssetKey(new URL(request.url).pathname)
  if (!key) return null
  const read = startRead(bucket, key, request.method === 'HEAD', ctx, timeoutMs)
  // 共用别人的读取时也只等自己的时限
  const asset = read && (await within(read, timeoutMs).catch(() => null))
  if (!asset) return null
  return new Response(asset.body, {
    headers: {
      'content-type': asset.contentType,
      // 与 public/_headers 的 /assets/* 相同：文件名随内容变，可以长期缓存
      'cache-control': 'public, max-age=31536000, immutable',
      etag: asset.etag,
    },
  })
}
