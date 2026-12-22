// 预渲染输出比对（openspec web-worker-slim tasks 1.2）：改动前后各构建一次，逐字比对全部预渲染 HTML、
// 站点地图与 robots，证明改动没有改变访客与搜索引擎看到的内容。
//
// 用法（在仓库根目录）：
//   1. 每次构建后（pnpm build）拍一份快照：
//        node scripts/compare-prerender.mjs snapshot <快照目录>
//      复制 apps/web/dist/client 下的 HTML / XML / TXT，再启动 vite preview，按 template.config.ts 的
//      seo.linking.sites[].previewHost 逐站抓取 robots.txt、llms.txt、sitemap.xml 及其子站点地图，写到 <快照目录>/_dynamic/<站点>/。
//   2. 比对两份快照（也可以直接传两个 dist/client，只比静态文件）：
//        node scripts/compare-prerender.mjs <旧快照> <新快照>
//      有差异时列出文件并以 1 退出。
//
// 登记的可变字段在比对前替换为占位符：每次预渲染随机生成的 CSP nonce、路由脱水状态里的渲染时间戳（VOLATILE_PATTERNS）。
// 构建日期不替换：两份快照的 meta.json 记录的构建日期必须相同（不同就报错，用 BUILD_DATE 固定后重新构建），
// 否则内容里真实的日期变化会和构建日期混在一起。其余任何差异（包括静态资源哈希）都算差异。
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { isMain } from './lib/is-main.mjs'

const root = resolve(import.meta.dirname, '..')
const CLIENT_DIR = join(root, 'apps/web/dist/client')
/** 参与比对的文件：预渲染页面、站点地图、robots 与 llms.txt；脚本、样式、图片不比（它们的变化已体现在 HTML 的引用里） */
const COMPARED = /\.(?:html|xml|txt)$/
const META_FILE = 'meta.json'

/**
 * 预渲染时每个请求随机生成的 CSP nonce（UUID）：从 `nonce="…"` 与 `<meta property="csp-nonce" content="…">`
 * 找出本页的 nonce 值，再把它在全文中的每次出现（含序列化状态）换成占位符。
 */
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const NONCE_SOURCES = [
  new RegExp(`nonce="(${UUID})"`, 'g'),
  new RegExp(`property="csp-nonce" content="(${UUID})"`, 'g'),
]

/**
 * 与内容无关、每次渲染都会变的片段（只在路由脱水脚本 ROUTER_SCRIPT 内替换）：路由脱水状态里每个匹配的渲染时间戳（`u:<毫秒>`），
 * 月相、逆行页数据里的渲染时刻（`nowMs:<毫秒>`，页面按它高亮「今天」，同一构建日内结果相同）。
 */
export const VOLATILE_PATTERNS = [
  { pattern: /(\{i:"(?:[^"\\]|\\.)*",u:)\d{10,}(?=,)/g, placeholder: '$1__UPDATED_AT__' },
  { pattern: /(\bnowMs:)\d{10,}/g, placeholder: '$1__NOW_MS__' },
]

/** TanStack Router 的脱水脚本（带 data-tsr-stream-part 属性）：渲染时间戳只出现在这里 */
const ROUTER_SCRIPT = /<script\b[^>]*\bdata-tsr-stream-part\b[^>]*>[\s\S]*?<\/script>/g

/** 递归列出目录中参与比对的文件（相对路径，按字典序） */
export function listCompared(dir) {
  const files = []
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (COMPARED.test(entry.name)) files.push(relative(dir, path))
    }
  }
  walk(dir)
  return files.sort()
}

function readMeta(dir) {
  const file = join(dir, META_FILE)
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
}

/** 把每次渲染都会变的片段（nonce、渲染时间戳）替换为占位符 */
export function normalize(text) {
  let result = text
  const nonces = new Set(
    NONCE_SOURCES.flatMap((source) => [...text.matchAll(source)].map((m) => m[1])),
  )
  for (const nonce of nonces) result = result.split(nonce).join('__NONCE__')
  // 时间戳只在路由脱水脚本（`<script data-tsr-stream-part>…</script>`）里替换：正文里同形的文字照常比对
  result = result.replace(ROUTER_SCRIPT, (script) =>
    VOLATILE_PATTERNS.reduce(
      (text, { pattern, placeholder }) => text.replace(pattern, placeholder),
      script,
    ),
  )
  return result
}

/** 第一处不同的位置附近的片段，便于定位 */
function firstDifference(a, b) {
  let index = 0
  while (index < a.length && index < b.length && a[index] === b[index]) index += 1
  const from = Math.max(0, index - 60)
  return { index, old: a.slice(from, index + 80), new: b.slice(from, index + 80) }
}

/**
 * 比对两个目录：返回 { onlyOld, onlyNew, changed: [{ file, index, old, new }] , compared }。
 * 两份快照都记录了构建日期且不同时抛错：日期相关的内容（月相、黄历、年份页）会整片不同，无法区分真实变化。
 */
export function compareDirs(oldDir, newDir) {
  const oldDate = readMeta(oldDir).buildDate
  const newDate = readMeta(newDir).buildDate
  if (oldDate && newDate && oldDate !== newDate)
    throw new Error(
      `两份快照的构建日期不同（${oldDate} / ${newDate}）：用同一个 BUILD_DATE 重新构建并拍快照后再比对`,
    )
  const oldFiles = listCompared(oldDir).filter((file) => file !== META_FILE)
  const newFiles = listCompared(newDir).filter((file) => file !== META_FILE)
  const newSet = new Set(newFiles)
  const oldSet = new Set(oldFiles)
  const changed = []
  for (const file of oldFiles) {
    if (!newSet.has(file)) continue
    const a = normalize(readFileSync(join(oldDir, file), 'utf8'))
    const b = normalize(readFileSync(join(newDir, file), 'utf8'))
    if (a !== b) changed.push({ file, ...firstDifference(a, b) })
  }
  return {
    compared: oldFiles.filter((file) => newSet.has(file)).length,
    onlyOld: oldFiles.filter((file) => !newSet.has(file)),
    onlyNew: newFiles.filter((file) => !oldSet.has(file)),
    changed,
  }
}

export function formatResult({ compared, onlyOld, onlyNew, changed }) {
  const lines = [`比对 ${compared} 个文件`]
  for (const file of onlyOld) lines.push(`  只在旧构建中：${file}`)
  for (const file of onlyNew) lines.push(`  只在新构建中：${file}`)
  for (const item of changed) {
    lines.push(`  内容不同：${item.file}（第 ${item.index} 个字符起）`)
    lines.push(`    旧：${JSON.stringify(item.old)}`)
    lines.push(`    新：${JSON.stringify(item.new)}`)
  }
  const total = onlyOld.length + onlyNew.length + changed.length
  lines.push(total === 0 ? '零差异' : `共 ${total} 处差异`)
  return lines.join('\n')
}

/** 站点地图索引或站点地图中的 <loc> 地址 */
export function sitemapLocs(xml) {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((match) =>
    match[1].replace(/&amp;/g, '&'),
  )
}

async function snapshot(outDir) {
  if (!existsSync(join(CLIENT_DIR, 'index.html')))
    throw new Error('缺少构建产物 apps/web/dist/client，请先运行 pnpm build')
  mkdirSync(outDir, { recursive: true })
  for (const file of listCompared(CLIENT_DIR)) {
    mkdirSync(dirname(join(outDir, file)), { recursive: true })
    copyFileSync(join(CLIENT_DIR, file), join(outDir, file))
  }
  // 与构建时同一来源（apps/web/scripts/build-date.ts）：快照要和构建在同一环境下取
  const { resolveBuildDate } = await import('../apps/web/scripts/build-date.ts')
  const buildDate = resolveBuildDate()
  writeFileSync(join(outDir, META_FILE), `${JSON.stringify({ buildDate }, null, 2)}\n`)

  const { startPreview, hostRequest } = await import('../apps/web/scripts/check-links.mjs')
  const config = (await import('../template.config.ts')).default
  const sites = (config.seo?.linking?.sites ?? []).filter((site) => site.previewHost)
  const preview = await startPreview()
  try {
    const send = hostRequest(preview.baseUrl, new Set(sites.map((site) => site.previewHost)))
    for (const site of sites) {
      const origin = `http://${site.previewHost}`
      const queue = ['/robots.txt', '/llms.txt', '/sitemap.xml']
      const seen = new Set()
      while (queue.length > 0) {
        const path = queue.shift()
        if (seen.has(path)) continue
        seen.add(path)
        const response = await send(`${origin}${path}`)
        const body = await response.text()
        const file = join(outDir, '_dynamic', site.previewHost, decodeURI(path))
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, `status ${response.status}\n${body}`)
        if (!path.endsWith('.xml')) continue
        // 站点地图索引里的子站点地图（地址指向正式域名，按路径改回 preview 抓取）
        for (const loc of sitemapLocs(body)) {
          const child = new URL(loc)
          if (child.pathname.endsWith('.xml')) queue.push(child.pathname)
        }
      }
    }
  } finally {
    preview.stop()
  }
  console.log(`快照已写入 ${outDir}（${listCompared(outDir).length} 个文件）`)
}

if (isMain(import.meta.url)) {
  const [first, second, third] = process.argv.slice(2)
  if (first === 'snapshot' && second) {
    await snapshot(resolve(second))
    process.exit(0)
  }
  if (!first || !second || third) {
    console.error(
      '用法：node scripts/compare-prerender.mjs snapshot <快照目录>\n' +
        '      node scripts/compare-prerender.mjs <旧快照或 dist/client> <新快照或 dist/client>',
    )
    process.exit(2)
  }
  const result = compareDirs(resolve(first), resolve(second))
  console.log(formatResult(result))
  if (result.onlyOld.length + result.onlyNew.length + result.changed.length > 0)
    process.exitCode = 1
}
