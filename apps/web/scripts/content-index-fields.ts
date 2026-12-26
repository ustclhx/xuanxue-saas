// 内容集合的索引字段白名单（openspec web-worker-slim design 决策 1，tasks 2.1）。本文件归项目所有。
//
// 服务端构建（scripts/content-split.ts）只把这里登记的字段留在 Worker 包里（站点地图、内链、列表与路由匹配同步读取），
// 每条内容的完整数据另写成同一版本的内部静态资源 `/_data/content/<集合>/<_meta.path>.json`，
// 服务端用到正文时经 `loadContent()`（src/server/content-store.ts）按条读取。
// 白名单之外的字段一律视为正文：html、sections、faq 等长字段不得登记（content-index-fields.test.ts 守着），
// 新增集合必须在这里登记（同一测试对照 content-collections.ts 的集合列表）。
// 键是 `content-collections` 生成模块的导出名（allTarots 等），也是正文文件的目录名。

/**
 * 每个集合留在 Worker 包里的字段。`_meta`（MDX 集合）或 `id`（构建期计算的数据表 moonData、retrogradeData）
 * 是定位正文文件的依据，必须保留（contentKey）。
 */
export const CONTENT_INDEX_FIELDS = {
  allPosts: [
    '_meta',
    'title',
    'summary',
    'date',
    'updatedAt',
    'cover',
    'coverAlt',
    'tags',
    'draft',
    'parent',
    'anchor_short',
    'related',
    'locale',
    'slug',
  ],
  allLegalShareds: ['_meta'],
  allLegalPages: [
    '_meta',
    'title',
    'seoTitle',
    'description',
    'updatedAt',
    'parent',
    'anchor_short',
    'related',
    'site',
    'locale',
    'slug',
  ],
  allDocs: [
    '_meta',
    'title',
    'description',
    'section',
    'order',
    // 文档站的站内搜索需要全部文档的纯文本（本项目 features.docs=false，集合为空）
    'searchText',
    'updatedAt',
    'parent',
    'anchor_short',
    'related',
    'locale',
    'slug',
  ],
  allNumerologies: [
    '_meta',
    'title',
    'heading',
    'description',
    'updated',
    'number',
    'locale',
    'slug',
  ],
  allTarots: [
    '_meta',
    'title',
    'heading',
    'description',
    'slug',
    'locale',
    'cardId',
    'arcana',
    'suit',
    'updated',
  ],
  allTarotFeelings: [
    '_meta',
    'title',
    'description',
    'slug',
    'locale',
    'cardId',
    'arcana',
    'suit',
    'updated',
  ],
  allConcepts: [
    '_meta',
    'title',
    'description',
    'slug',
    'locale',
    'aliases',
    'conceptKey',
    'block',
    'updated',
  ],
  allAlmanacs: ['_meta', 'month', 'locale', 'key', 'title', 'description'],
  allTaiSuiYears: ['_meta', 'year', 'title', 'description', 'heading', 'locale', 'key'],
  allGuides: [
    '_meta',
    'title',
    'answer_summary',
    'kind',
    'updatedAt',
    'draft',
    'parent',
    'anchor_short',
    'related',
    'locale',
    'slug',
  ],
  allZodiacs: [
    '_meta',
    'title',
    'heading',
    'description',
    'slug',
    'locale',
    'updated',
    'key',
    'branch',
  ],
  allTojeongs: ['_meta', 'title', 'description', 'heading', 'updated', 'locale'],
  allMoons: [
    '_meta',
    'title',
    'heading',
    'description',
    'month',
    'moon_name',
    'updated',
    'locale',
    'key',
  ],
  allMoonData: ['id', 'buildDate', 'startDate', 'endDate', 'years'],
  allWesternZodiacs: [
    '_meta',
    'title',
    'heading',
    'description',
    'updated',
    'locale',
    'key',
    'kind',
  ],
  allTarotSpreads: ['_meta', 'title', 'heading', 'description', 'updated', 'locale', 'key'],
  allYearlies: [
    '_meta',
    'title',
    'heading',
    'description',
    'slug',
    'locale',
    'year',
    'branch',
    'updated',
    'key',
  ],
  allCompats: [
    '_meta',
    'title',
    'description',
    'heading',
    'short',
    'note',
    'tool_anchor',
    'updated',
    'locale',
    'page',
    'og_title',
  ],
  allZodiacPairs: [
    '_meta',
    'title',
    'heading',
    'description',
    'slug',
    'locale',
    'pair',
    'updated',
    'key',
    'og_title',
  ],
  allAngelNumbers: [
    '_meta',
    'title',
    'heading',
    'description',
    'updated',
    'locale',
    'key',
    'theme',
  ],
  allPersonalYears: [
    '_meta',
    'title',
    'heading',
    'description',
    'updated',
    'locale',
    'key',
    'number',
    'og_title',
  ],
  allTarotYears: [
    '_meta',
    'title',
    'heading',
    'description',
    'updated',
    'locale',
    'key',
    'og_title',
  ],
  allNatalCharts: ['_meta', 'title', 'heading', 'description', 'updated', 'locale', 'key'],
  allRetrogradeCalendars: ['_meta', 'title', 'heading', 'description', 'updated', 'locale', 'key'],
  allRetrogradeData: ['id', 'buildDate', 'years', 'searchStartMs', 'searchEndMs'],
} as const satisfies Readonly<Record<string, readonly string[]>>

export type ContentCollectionName = keyof typeof CONTENT_INDEX_FIELDS

/**
 * 解锁邮件的六语文案（messages/<locale>/readings-email.json，只在服务端异步发信时用到）同样移出 Worker 包：
 * `/_data/readings-email/<locale>.json`（features/readings/optin-email.ts 经同一读取层读取）。
 */
export const READING_EMAIL_DATA_PREFIX = '/_data/readings-email'

export function readingEmailDataPath(locale: string): string {
  return `${READING_EMAIL_DATA_PREFIX}/${encodeURIComponent(locale)}.json`
}

/** 正文文件的内部路径前缀（公开请求一律 404，features/site/static-pages.ts 的 isInternalSitePath） */
export const CONTENT_DATA_PREFIX = '/_data/content'

/** 一条内容在本集合内的唯一键：MDX 集合取 `_meta.path`（`<locale>/<slug>` 等），数据表取 `id` */
export function contentKey(entry: Readonly<Record<string, unknown>>): string {
  const meta = entry._meta as { path?: unknown } | undefined
  const key = typeof meta?.path === 'string' ? meta.path : entry.id
  if (typeof key !== 'string' || !key)
    throw new Error('内容条目缺少 _meta.path 或 id，无法定位正文文件')
  return key
}

/** 一条内容的正文文件地址：`/_data/content/<集合>/<_meta.path>.json`（各段按 URL 编码） */
export function contentDataPath(collection: string, metaPath: string): string {
  const segments = metaPath.split('/').map((segment) => encodeURIComponent(segment))
  return `${CONTENT_DATA_PREFIX}/${collection}/${segments.join('/')}.json`
}

/** 只保留索引字段（按原对象的键顺序） */
export function indexEntry(
  entry: Readonly<Record<string, unknown>>,
  fields: readonly string[],
): Record<string, unknown> {
  const keep = new Set(fields)
  return Object.fromEntries(Object.entries(entry).filter(([key]) => keep.has(key)))
}
