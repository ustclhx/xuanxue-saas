// 内容集合的服务端入口（openspec web-worker-slim design 决策 1，tasks 2.3）。本文件归项目所有。
//
// 服务端代码只经本模块读取内容集合（content-split.test.ts 守着：其他源码不得直接导入 'content-collections'）：
//   - `allTarots` 等导出是索引：只有 apps/web/scripts/content-index-fields.ts 登记的字段，类型上也只有这些字段，
//     站点地图、内链、列表与路由匹配同步使用；
//   - 用到正文（html、sections、faq 等）时 `await loadContent(集合, 索引条目)` 取完整条目，
//     与 content-collections 生成的数据逐字段相同（键顺序不变）。
// 数据来源：生产构建（scripts/content-split.ts 定义 __CONTENT_SPLIT__）经 ASSETS 读同一版本的
// `/_data/content/<集合>/<_meta.path>.json`；`vite dev` 与单元测试直接从生成目录的同一份数据里取。
// 只换数据来源，缓存（只缓存已读完的结果）、日志与失败处理相同。读取路径不访问数据库。

import * as generated from 'content-collections'
import {
  CONTENT_INDEX_FIELDS,
  type ContentCollectionName,
  contentDataPath,
  contentKey,
  indexEntry,
} from '../../scripts/content-index-fields.ts'
import { isContentUnavailable } from './content-unavailable.ts'

type Generated = typeof generated

/** 一个集合的完整条目（content-collections 生成的类型） */
export type ContentEntry<K extends ContentCollectionName> = Generated[K][number]

type IndexField<K extends ContentCollectionName> = (typeof CONTENT_INDEX_FIELDS)[K][number]

/** 一个集合的索引条目：只含登记的索引字段 */
export type ContentIndexEntry<K extends ContentCollectionName> = Pick<
  ContentEntry<K>,
  IndexField<K> & keyof ContentEntry<K>
>

// 登记的索引字段必须是该集合真实存在的字段（拼错或字段改名时类型检查报错）
type UnknownIndexFields = {
  [K in ContentCollectionName]: Exclude<IndexField<K>, keyof ContentEntry<K>>
}
const _indexFieldsExist: { [K in ContentCollectionName]: never } = {} as UnknownIndexFields
void _indexFieldsExist

const SPLIT = typeof __CONTENT_SPLIT__ !== 'undefined' && __CONTENT_SPLIT__

/** 生成模块里一个集合的条目 */
function entriesOf(collection: ContentCollectionName): readonly Record<string, unknown>[] {
  // biome-ignore lint/performance/noDynamicNamespaceImportAccess: 服务端本就需要全部集合；浏览器包靠下方导出的无副作用标注整体去掉
  return generated[collection] as readonly Record<string, unknown>[]
}

/**
 * 索引数组：生产构建中集合模块已被改写为只含索引字段；dev 与单元测试中按同一白名单投影，
 * 让依赖正文字段的同步代码在开发时就暴露，而不是只在线上缺字段。
 */
function index<K extends ContentCollectionName>(collection: K): ContentIndexEntry<K>[] {
  const entries = entriesOf(collection)
  if (SPLIT) return entries as ContentIndexEntry<K>[]
  return entries.map((entry) =>
    indexEntry(entry, CONTENT_INDEX_FIELDS[collection]),
  ) as ContentIndexEntry<K>[]
}

// 无副作用标注：*.functions.ts 会进客户端（处理函数被剥离），未用到的索引不能把内容集合带进客户端产物
// （scripts/check-content-split.mjs 构建后检查客户端 sourcemap）
export const allPosts = /* @__PURE__ */ index('allPosts')
export const allLegalPages = /* @__PURE__ */ index('allLegalPages')
export const allDocs = /* @__PURE__ */ index('allDocs')
export const allNumerologies = /* @__PURE__ */ index('allNumerologies')
export const allTarots = /* @__PURE__ */ index('allTarots')
export const allTarotFeelings = /* @__PURE__ */ index('allTarotFeelings')
export const allConcepts = /* @__PURE__ */ index('allConcepts')
export const allAlmanacs = /* @__PURE__ */ index('allAlmanacs')
export const allTaiSuiYears = /* @__PURE__ */ index('allTaiSuiYears')
export const allGuides = /* @__PURE__ */ index('allGuides')
export const allZodiacs = /* @__PURE__ */ index('allZodiacs')
export const allTojeongs = /* @__PURE__ */ index('allTojeongs')
export const allMoons = /* @__PURE__ */ index('allMoons')
export const allMoonData = /* @__PURE__ */ index('allMoonData')
export const allWesternZodiacs = /* @__PURE__ */ index('allWesternZodiacs')
export const allTarotSpreads = /* @__PURE__ */ index('allTarotSpreads')
export const allYearlies = /* @__PURE__ */ index('allYearlies')
export const allCompats = /* @__PURE__ */ index('allCompats')
export const allZodiacPairs = /* @__PURE__ */ index('allZodiacPairs')
export const allAngelNumbers = /* @__PURE__ */ index('allAngelNumbers')
export const allPersonalYears = /* @__PURE__ */ index('allPersonalYears')
export const allTarotYears = /* @__PURE__ */ index('allTarotYears')
export const allNatalCharts = /* @__PURE__ */ index('allNatalCharts')
export const allRetrogradeCalendars = /* @__PURE__ */ index('allRetrogradeCalendars')
export const allRetrogradeData = /* @__PURE__ */ index('allRetrogradeData')

/**
 * 取一条索引条目对应的完整内容（与 content-collections 生成数据逐字段相同）。
 * 读取失败抛 503 AppError（CONTENT_UNAVAILABLE）。
 */
export async function loadContent<K extends ContentCollectionName>(
  collection: K,
  entry: ContentIndexEntry<K>,
): Promise<ContentEntry<K>> {
  const key = contentKey(entry as Record<string, unknown>)
  // 按需加载：客户端组件会经 *.functions.ts 间接引用本模块的索引导出，静态导入会把
  // internal-data → @xuanxue/shared/log（node:async_hooks）带进浏览器包并在加载时报错
  const { loadInternalData } = await import('./internal-data.ts')
  try {
    return await loadInternalData(contentDataPath(collection, key), collection, () => {
      const found = entriesOf(collection).find((item) => contentKey(item) === key)
      if (!found) throw new Error('content entry not found')
      return found as ContentEntry<K>
    })
  } catch (error) {
    if (isContentUnavailable(error)) await markUnavailable()
    throw error
  }
}

/**
 * 正文读取失败时本次响应为 503 + no-store（public-site-availability）：server function 的错误响应
 * 与服务端渲染都取本次请求的响应状态与头，避免缓存层留下错误结果。
 */
async function markUnavailable() {
  const { setResponseHeader, setResponseStatus } = await import('@tanstack/react-start/server')
  setResponseStatus(503)
  setResponseHeader('cache-control', 'no-store')
}
