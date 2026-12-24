import { log } from '@xuanxue/shared/log'

/**
 * 带内容指纹的构建文件名；与发版时另存的范围一致（scripts/deploy/release-assets.mjs 的同名常量）。
 * 文件名含中日韩文字，所以只排除路径分隔符、`%` 与控制字符，source map 不算。
 */
export const RELEASE_ASSET_NAME = /^[^/\\%\p{Cc}]+-[A-Za-z0-9_-]{8}\.(?!map$)[A-Za-z0-9]+$/u

const DIRECTORY = '/assets/'
/** 桶没有及时回应就当没有：页面等脚本，不能一直挂着 */
const TIMEOUT_MS = 2000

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

/**
 * 本版没有的构建文件，从发版时另存的私有桶里取（scripts/deploy/release-assets.mjs）：发版后约一分钟新旧版本混用，
 * 新页面的脚本可能落到旧版本，旧页面的脚本可能落到新版本。没有绑定、桶里没有（本地总是空的）、桶报错或超时都返回 null，
 * 由调用方回不缓存的 404。
 */
export async function releaseAsset(
  request: Request,
  bucket: R2Bucket | undefined,
  timeoutMs = TIMEOUT_MS,
): Promise<Response | null> {
  if (!bucket || (request.method !== 'GET' && request.method !== 'HEAD')) return null
  const key = releaseAssetKey(new URL(request.url).pathname)
  if (!key) return null
  let timer: ReturnType<typeof setTimeout> | undefined
  let read: Promise<R2Object | R2ObjectBody | null> | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('release asset bucket timed out')), timeoutMs)
    })
    read = request.method === 'HEAD' ? bucket.head(key) : bucket.get(key)
    const object = await Promise.race([read, timeout])
    const contentType = object?.httpMetadata?.contentType
    if (!object || !contentType) return null
    return new Response('body' in object ? object.body : null, {
      headers: {
        'content-type': contentType,
        // 与 public/_headers 的 /assets/* 相同：文件名随内容变，可以长期缓存
        'cache-control': 'public, max-age=31536000, immutable',
        etag: object.httpEtag,
      },
    })
  } catch (error) {
    log.warn('release_assets.read_failed', { error })
    // 超时后才到的内容没人读，放掉它占的连接
    read
      ?.then((object) => void (object && 'body' in object && object.body.cancel()))
      .catch(() => {})
    return null
  } finally {
    clearTimeout(timer)
  }
}
