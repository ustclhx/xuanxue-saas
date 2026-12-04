import { readFileSync, writeFileSync } from 'node:fs'
import { isMain } from '../lib/is-main.mjs'

/**
 * IndexNow 提交（docs/analytics.md §6）。收录加速不是发布条件：未配置密钥时跳过，失败只告警，始终以 0 退出。
 *
 * 生产发布只提交这一版新增和内容改过的网址：部署前 `snapshot` 记下线上站点地图（子地图清单、地址与 lastmod），
 * 部署后 `changed` 读新的站点地图并对比。每次发版全量提交会让必应收到远超网址总数的重复提交，
 * 必应建议避免批量提交。`full` 全量提交只用于新站上线当天手动补交（growth:provision 的 indexnow 步骤）。
 * 对比依赖两侧站点地图都完整：任何一侧无法确认完整时该站不提交（宁可不推，不能把旧地址当新增推出去）。
 */
const ENDPOINT = 'https://api.indexnow.org/indexnow'
const MAX_URLS = 10_000
/** 一次普通发版应为零或个位数；超过说明对比可能误判，截断防止又全量推 */
export const CHANGED_LIMIT = 50
/** 每站读图与逐页确认的总时限，超过就只提交已确认的地址 */
export const SITE_BUDGET_MS = 90_000
const TIMEOUT = 20_000
const CONCURRENCY = 5

class StepError extends Error {
  constructor(step, message) {
    super(message)
    this.step = step
  }
}

const reason = (error) =>
  error instanceof StepError
    ? `${error.step}: ${error.message}`
    : error instanceof Error
      ? error.name === 'TimeoutError' || error.name === 'AbortError'
        ? 'timed out'
        : error.message
      : 'unknown'

/**
 * 解析一份站点地图并确认完整：根元素必须是 urlset 或 sitemapindex 且正常闭合，
 * 每个 <url>/<sitemap> 条目都有 <loc>。HTTP 200 的错误页、被截断的 XML 都会被拒绝。
 */
export function parseSitemap(xml, source) {
  const body = xml.trim().replace(/^<\?xml[^>]*\?>\s*/i, '')
  const root = body.match(/^<(urlset|sitemapindex)\b/i)?.[1]?.toLowerCase()
  if (!root) throw new Error(`${source} is not a sitemap`)
  if (!new RegExp(`</${root}>$`, 'i').test(body)) throw new Error(`${source} is incomplete`)
  const tag = root === 'urlset' ? 'url' : 'sitemap'
  const opened = body.match(new RegExp(`<${tag}\\b`, 'gi'))?.length ?? 0
  const entries = [...body.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'gi'))].map(
    ([, entry]) => ({
      loc: entry.match(/<loc>\s*([^<\s]+)\s*<\/loc>/i)?.[1],
      lastmod: entry.match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i)?.[1] ?? '',
    }),
  )
  if (entries.length !== opened || entries.some((entry) => !entry.loc))
    throw new Error(`${source} has malformed entries`)
  return { index: root === 'sitemapindex', entries }
}

/**
 * 读取本站站点地图（索引则展开本站全部子地图），返回 { children, urls }：
 * children 为本站子地图地址（排序后），urls 为 { 地址: lastmod }，没有 lastmod 的记为空串。
 * 根或任一本站子地图读取失败、不完整，整体抛错。
 */
export async function readSitemap({ baseUrl, fetchImpl = fetch, signal }) {
  const { origin } = new URL(baseUrl)
  const sameSite = (url) => URL.canParse(url) && new URL(url).origin === origin
  const read = async (url) => {
    const response = await fetchImpl(url, { signal: signal ?? AbortSignal.timeout(TIMEOUT) })
    const path = new URL(url).pathname
    if (!response.ok) throw new Error(`${path} status ${response.status}`)
    return parseSitemap(await response.text(), path)
  }
  const root = await read(`${origin}/sitemap.xml`)
  const children = root.index
    ? [...new Set(root.entries.map((entry) => entry.loc).filter(sameSite))].sort()
    : []
  if (root.index && !children.length)
    throw new Error('sitemap index lists no sitemaps on this site')
  const pages = root.index
    ? (await Promise.all(children.map(read))).flatMap((child) => child.entries)
    : root.entries
  const urls = {}
  for (const { loc, lastmod } of pages) if (sameSite(loc) && !(loc in urls)) urls[loc] = lastmod
  if (!Object.keys(urls).length) throw new Error('sitemap has no URLs on this site')
  return { children, urls }
}

/** 快照结构是否完整（来自文件，可能被截断或是旧格式） */
export const validSnapshot = (value) =>
  value !== null &&
  typeof value === 'object' &&
  Array.isArray(value.children) &&
  value.children.every((child) => typeof child === 'string') &&
  value.urls !== null &&
  typeof value.urls === 'object' &&
  Object.keys(value.urls).length > 0 &&
  Object.values(value.urls).every((lastmod) => typeof lastmod === 'string')

/**
 * 部署前后站点地图对比：新增的地址在前，lastmod 变了的在后，各自保持站点地图顺序。
 * lastmod 只在两侧都有日期且不同时算改动；空与有日期互换是输出口径变化，不代表内容改了。
 */
export function changedUrls(before, after) {
  const added = []
  const updated = []
  for (const [loc, lastmod] of Object.entries(after)) {
    if (!(loc in before)) added.push(loc)
    else if (before[loc] && lastmod && before[loc] !== lastmod) updated.push(loc)
  }
  return { added, updated }
}

/** 读取 HTML 标签属性（支持等号两侧空白、单双引号与无引号写法），属性名转小写 */
function attributes(tag) {
  const attrs = {}
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
  for (const [, name, double, single, bare] of tag.replace(/^<\w+/, '').matchAll(pattern))
    attrs[name.toLowerCase()] = double ?? single ?? bare ?? ''
  return attrs
}

/** 页面 HTML 是否带 robots noindex（name 为 robots 或任一搜索引擎专用名） */
export function hasNoindexMeta(html) {
  return [...html.matchAll(/<meta\b[^>]*>/gi)].some(([tag]) => {
    const { name = '', content = '' } = attributes(tag)
    return /^(robots|bingbot|googlebot)$/i.test(name.trim()) && /\bnoindex\b/i.test(content)
  })
}

/** 页面是否可提交：200 且响应头与 meta robots 都没有 noindex（以线上页面的实际输出为准） */
async function indexable(url, fetchImpl, signal) {
  const response = await fetchImpl(url, { signal, redirect: 'manual' })
  if (response.status !== 200) return false
  if (/\bnoindex\b/i.test(response.headers.get('x-robots-tag') ?? '')) return false
  return !hasNoindexMeta(await response.text())
}

async function post({ origin, host, key, urlList, fetchImpl }) {
  let response
  try {
    response = await fetchImpl(ENDPOINT, {
      method: 'POST',
      signal: AbortSignal.timeout(TIMEOUT),
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host, key, keyLocation: `${origin}/indexnow.txt`, urlList }),
    })
  } catch (error) {
    // 请求已发出但没等到回复：对方可能收到了，结果未知
    throw new StepError('submit', `no response (${reason(error)}), result unknown`)
  }
  if (!response.ok) throw new StepError('submit', `indexnow status ${response.status}`)
}

/** 全量提交站点地图中的本站地址：只用于新站上线当天手动补交，不在日常发版后运行 */
export async function submitIndexNow({ baseUrl, key, fetchImpl = fetch, write = console.error }) {
  if (!key) {
    write('indexnow: INDEXNOW_KEY not set, skipped')
    return { status: 'skipped' }
  }
  try {
    const { origin, host } = new URL(baseUrl)
    const { urls } = await readSitemap({ baseUrl, fetchImpl })
    const urlList = Object.keys(urls).slice(0, MAX_URLS)
    await post({ origin, host, key, urlList, fetchImpl })
    write(`indexnow: submitted ${urlList.length} URLs`)
    return { status: 'submitted', count: urlList.length }
  } catch (error) {
    // 不输出请求体，避免密钥进入日志。
    write(`warning: indexnow failed: ${error instanceof StepError ? error.message : reason(error)}`)
    return { status: 'failed' }
  }
}

/** 部署前记下各站线上站点地图；某站读取失败或不完整只告警，部署后该站不提交 */
export async function snapshotSitemaps({ baseUrls, fetchImpl = fetch, write = console.error }) {
  const snapshot = {}
  for (const baseUrl of baseUrls) {
    const { origin, host } = new URL(baseUrl)
    try {
      snapshot[origin] = await readSitemap({ baseUrl, fetchImpl })
      write(
        `indexnow: ${host} snapshot ${Object.keys(snapshot[origin].urls).length} URLs in ${snapshot[origin].children.length || 1} sitemaps`,
      )
    } catch (error) {
      write(
        `warning: indexnow ${host}: snapshot failed (${reason(error)}); this site will submit 0 URLs after deploy`,
      )
    }
  }
  return snapshot
}

/**
 * 部署后提交这一版新增和 lastmod 变化的地址。没有完整的部署前快照、部署后站点地图不完整、
 * 或子地图清单变了时不提交（不退回全量）；候选并发确认页面可索引（noindex、非 200 不提交），
 * 最多 limit 个，整站耗时不超过 budgetMs。每站固定输出一行 `indexnow: <域名> result: ...`。
 */
export async function submitChanged({
  baseUrl,
  key,
  before,
  limit = CHANGED_LIMIT,
  budgetMs = SITE_BUDGET_MS,
  fetchImpl = fetch,
  write = console.error,
}) {
  const { origin, host } = new URL(baseUrl)
  const result = (status, count, detail) => {
    const counted = status === 'unknown' ? 'submission result unknown' : `submitted ${count} URLs`
    write(
      `${status === 'submitted' ? '' : 'warning: '}indexnow: ${host} result: ${counted}${detail ? ` (${detail})` : ''}`,
    )
    return { status, count }
  }
  if (!key) return result('skipped', 0, 'INDEXNOW_KEY not set')
  if (!validSnapshot(before))
    return result(
      'skipped',
      0,
      'snapshot: no complete pre-deploy sitemap snapshot, not falling back to full submission',
    )

  const deadline = Date.now() + budgetMs
  const signal = () => AbortSignal.timeout(Math.max(1, Math.min(TIMEOUT, deadline - Date.now())))
  let after
  try {
    after = await readSitemap({ baseUrl, fetchImpl, signal: signal() })
  } catch (error) {
    return result('failed', 0, `read-after-deploy: ${reason(error)}`)
  }
  if (after.children.join('\n') !== before.children.join('\n'))
    return result(
      'skipped',
      0,
      `compare: sitemap list changed (${before.children.length} -> ${after.children.length} sitemaps), cannot tell new pages from a broken snapshot`,
    )

  const { added, updated } = changedUrls(before.urls, after.urls)
  const candidates = [...added, ...updated]
  const urlList = []
  let excluded = 0
  let unchecked = 0
  let next = 0
  let outOfTime = false
  // 并发确认，凑够 limit 或到时限就停；保持候选顺序
  const checked = new Array(candidates.length)
  const worker = async () => {
    while (next < candidates.length) {
      if (Date.now() >= deadline) {
        outOfTime = true
        return
      }
      if (checked.filter((state) => state === 'ok').length >= limit) return
      const index = next++
      try {
        checked[index] = (await indexable(candidates[index], fetchImpl, signal()))
          ? 'ok'
          : 'excluded'
      } catch {
        checked[index] = 'unchecked'
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  for (const [index, state] of checked.entries()) {
    if (state === 'ok' && urlList.length < limit) urlList.push(candidates[index])
    else if (state === 'excluded') excluded++
    else if (state === 'unchecked') unchecked++
  }
  const notReached = candidates.length - checked.filter(Boolean).length
  const notes = [`${added.length} new, ${updated.length} updated`]
  if (excluded) notes.push(`${excluded} noindex or non-200 excluded`)
  if (unchecked) notes.push(`${unchecked} could not be checked`)
  if (outOfTime)
    notes.push(`check-pages: time budget of ${budgetMs / 1000}s used up, ${notReached} not checked`)
  if (candidates.length > limit && urlList.length === limit)
    write(
      `warning: indexnow ${host}: ${candidates.length} changed URLs exceed the limit of ${limit}, ` +
        `submitting the first ${limit} only; check whether sitemap lastmod changed unexpectedly`,
    )
  if (!urlList.length) return result(outOfTime ? 'failed' : 'submitted', 0, notes.join('; '))
  try {
    await post({ origin, host, key, urlList, fetchImpl })
  } catch (error) {
    const unknown = /result unknown/.test(error.message)
    return result(unknown ? 'unknown' : 'failed', 0, [...notes, reason(error)].join('; '))
  }
  for (const url of urlList) write(`  ${url}`)
  return result(outOfTime ? 'failed' : 'submitted', urlList.length, notes.join('; '))
}

/**
 * 用法：
 *   submit-indexnow.mjs snapshot <快照文件> <站点地址>...   部署前
 *   submit-indexnow.mjs changed <快照文件> <站点地址>...    部署后
 *   submit-indexnow.mjs full <站点地址>                     新站上线手动全量补交
 */
async function main([command, ...args]) {
  const key = process.env.INDEXNOW_KEY
  if (command === 'full') return submitIndexNow({ baseUrl: args[0], key })
  const [file, ...baseUrls] = args
  if (command === 'snapshot') {
    if (!key) return console.error('indexnow: INDEXNOW_KEY not set, snapshot skipped')
    writeFileSync(file, JSON.stringify(await snapshotSitemaps({ baseUrls })))
    return
  }
  if (command === 'changed') {
    let snapshot = {}
    try {
      snapshot = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      // 快照缺失或损坏按「没有完整快照」处理，不退回全量
    }
    for (const baseUrl of baseUrls)
      await submitChanged({ baseUrl, key, before: snapshot?.[new URL(baseUrl).origin] })
    return
  }
  console.error('usage: submit-indexnow.mjs snapshot|changed <file> <url>... | full <url>')
  process.exitCode = 1
}

if (isMain(import.meta.url)) await main(process.argv.slice(2))
