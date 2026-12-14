import type { KeyValueStore } from '@xuanxue/platform'
import { log } from '@xuanxue/shared/log'
import type { WebRuntime } from '../../server/runtime.ts'
import type { PricingCatalog } from './pricing-data.ts'
import { readPricingCatalog } from './pricing-read.ts'

export const PRICING_CACHE_KEY = 'pricing:catalog:v1'
const MEMORY_TTL_MS = 60_000
const CACHE_TIMEOUT_MS = 500
/** 共享缓存也没有目录时，首个请求最多等实时读取这么久，超时才退回构建快照 */
export const COLD_READ_TIMEOUT_MS = 1500
export const CATALOG_REFRESH_MS = 5 * 60_000

interface Entry {
  catalog: PricingCatalog
  fetchedAt: number
}

/** 读取不能拖住首屏，写入也不能无限占用实例的刷新标记。 */
async function cacheOperation<T>(operation: 'read' | 'write', run: () => Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Pricing cache timeout')), CACHE_TIMEOUT_MS)
      }),
    ])
  } catch (error) {
    log.warn('pricing.cache_unavailable', { operation, error })
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

function readShared(cache: KeyValueStore) {
  return cacheOperation('read', () => cache.get<Entry>(PRICING_CACHE_KEY, 'json'))
}

/** 只跨请求保存普通数据和刷新状态，不能复用 Worker 的数据库客户端或 I/O Promise。 */
export function createPricingCache(now = Date.now) {
  let local: Entry | undefined
  let expiresAt = 0
  let refreshing: symbol | undefined
  /** 本实例正在进行的首次实时读取 */
  let inflight: { load: Promise<PricingCatalog>; fetchedAt: number } | undefined

  async function refresh(
    cache: KeyValueStore,
    load: () => Promise<PricingCatalog>,
    source: 'background' | 'admin',
    // 以查库开始时间判断先后，避免较慢的旧查询反而得到更新的时间戳。
    fetchedAt = now(),
  ) {
    const current = Symbol()
    refreshing = current
    try {
      const catalog = await load()
      if (current !== refreshing) return
      // 另一实例的管理员可能刚提交。无法核对共享版本时只更新本地，避免覆盖新目录。
      const shared = source === 'background' ? await readShared(cache) : null
      if (current !== refreshing) return
      expiresAt = fetchedAt + MEMORY_TTL_MS
      if (shared && shared.fetchedAt > fetchedAt) {
        local = shared
        return
      }
      const entry = { catalog, fetchedAt }
      local = entry
      if (shared !== undefined)
        await cacheOperation('write', () => cache.put(PRICING_CACHE_KEY, JSON.stringify(entry)))
    } catch (error) {
      log.warn('pricing.database_unavailable', { error })
    } finally {
      if (current === refreshing) refreshing = undefined
    }
  }

  async function read(
    runtime: Pick<WebRuntime, 'cache' | 'publicDb' | 'background'>,
    snapshot: PricingCatalog,
  ): Promise<PricingCatalog> {
    if (now() < expiresAt) return local?.catalog ?? snapshot
    const shared = await readShared(runtime.cache)
    // 等待共享缓存期间，其他请求可能已经补齐了目录。
    const time = now()
    if (time < expiresAt) return local?.catalog ?? snapshot
    // 按两份目录中较新的时间判断，避免共享副本滞后时每分钟都查库。
    if (shared && (!local || shared.fetchedAt >= local.fetchedAt)) local = shared
    // 共享缓存里没有这个键（首次部署或被清掉）且本实例也没有：发布构建的快照不是真实目录，
    // 先限时实时读取，超时或失败才退回快照。共享缓存本身超时（undefined）不在此列，照旧不等数据库。
    if (shared === null && !local) return coldRead(runtime, snapshot, time)
    const catalog = local?.catalog ?? snapshot
    expiresAt = time + MEMORY_TTL_MS
    if (shared && local && time < local.fetchedAt + CATALOG_REFRESH_MS) {
      // 临近刷新时间时缩短内存有效期，避免再多等一分钟。
      expiresAt = Math.min(expiresAt, local.fetchedAt + CATALOG_REFRESH_MS)
    } else if (!refreshing && runtime.background) {
      runtime.background.waitUntil(
        refresh(runtime.cache, () => readPricingCatalog(runtime.publicDb), 'background'),
      )
    }
    return catalog
  }

  async function coldRead(
    runtime: Pick<WebRuntime, 'cache' | 'publicDb' | 'background'>,
    snapshot: PricingCatalog,
    fetchedAt: number,
  ): Promise<PricingCatalog> {
    // 同一实例并发的首批请求合用同一个在途读取，免得各自查库、有的读到有的超时。
    // 只共享解析好的普通数据（Promise 的结果），数据库连接仍属发起它的请求；
    // 每个请求各自计时，拿不到就按自己的截止时间退回快照。
    const joined = inflight
    const current = joined ?? { load: readPricingCatalog(runtime.publicDb), fetchedAt }
    if (!joined) {
      inflight = current
      const clear = () => {
        if (inflight === current) inflight = undefined
      }
      current.load.then(clear, clear)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const catalog = await Promise.race([
      current.load,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), COLD_READ_TIMEOUT_MS)
      }),
    ])
      .catch(() => undefined)
      .finally(() => clearTimeout(timer))
    // 发起读取的请求负责收尾：超时或失败时同一查询转后台继续，完成后补齐内存与共享缓存（失败由 refresh 记告警）
    const task = joined
      ? undefined
      : refresh(runtime.cache, () => current.load, 'background', current.fetchedAt)
    if (task) runtime.background?.waitUntil(task)
    if (catalog) {
      if (!local || local.fetchedAt <= current.fetchedAt) {
        local = { catalog, fetchedAt: current.fetchedAt }
        expiresAt = current.fetchedAt + MEMORY_TTL_MS
      }
      return catalog
    }
    expiresAt = now() + MEMORY_TTL_MS
    return snapshot
  }

  return { read, refresh }
}

export const pricingCache = createPricingCache()
