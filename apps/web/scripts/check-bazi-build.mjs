// pnpm build 后验证实际静态页面与八字懒加载 chunk；CI 与本地使用同一检查。
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { entryDynamicImports, entryScripts, staticClosure } from './check-home-bundle.mjs'

const web = fileURLToPath(new URL('../', import.meta.url))
const dist = join(web, 'dist/client')
const concepts = JSON.parse(
  readFileSync(join(web, '.content-collections/generated/allConcepts.js'), 'utf8')
    .replace(/^\s*export default\s*/, '')
    .trim()
    .replace(/;$/, ''),
)
assert.equal(concepts.length, 24, 'Expected 24 concept pages')
const pathOf = (page) =>
  `/${page.locale.toLowerCase()}/${page.locale === 'ko' ? '사주' : '八字'}/${page.slug}`
const files = readdirSync(dist, { recursive: true }).filter((file) => file.endsWith('.html'))
const expected = [
  '/zh-hant',
  '/zh-hans',
  '/ko',
  '/zh-hant/紫微斗數排盤',
  '/zh-hant/命盤查詢',
  '/zh-hans/紫微斗数排盘',
  '/zh-hans/命盘查询',
  '/ko/사주궁합',
  ...concepts.map(pathOf),
]
for (const path of expected)
  assert(files.includes(`${path.slice(1)}.html`), `Missing HTML: ${path}`)
const conceptFiles = files.filter((file) => /^(zh-hant\/八字|zh-hans\/八字|ko\/사주)\//u.test(file))
assert.equal(conceptFiles.length, 24, 'Unexpected concept HTML count')

function links(html) {
  return [...html.matchAll(/<link\b[^>]*>/g)].map(([tag]) =>
    Object.fromEntries(
      [...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key.toLowerCase(), value]),
    ),
  )
}
for (const page of concepts) {
  const html = readFileSync(join(dist, `${pathOf(page).slice(1)}.html`), 'utf8')
  assert.equal([...html.matchAll(/<title>/g)].length, 1, `Title count: ${pathOf(page)}`)
  assert.equal([...html.matchAll(/<h1\b/g)].length, 1, `H1 count: ${pathOf(page)}`)
  const headLinks = links(html)
  const canonical = headLinks.find((link) => link.rel === 'canonical')
  assert.equal(decodeURI(new URL(canonical.href).pathname), pathOf(page))
  const translations = concepts.filter((other) => other.conceptKey === page.conceptKey)
  const alternatives = headLinks.filter(
    (link) => link.rel === 'alternate' && link.hreflang !== 'x-default',
  )
  assert.equal(alternatives.length, translations.length, `Unexpected hreflang: ${pathOf(page)}`)
  for (const other of translations) {
    const alternate = alternatives.find((link) => link.hreflang === other.locale)
    assert(alternate, `Missing ${other.locale} hreflang: ${pathOf(page)}`)
    assert.equal(decodeURI(new URL(alternate.href).pathname), pathOf(other))
  }
  const schemas = [
    ...html.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs),
  ].map(([, json]) => JSON.parse(json))
  assert(
    schemas.some(
      (schema) => schema['@type'] === 'FAQPage' && schema.mainEntity.length === page.faq.length,
    ),
    `Missing FAQ: ${pathOf(page)}`,
  )
}

// 通过 sourcemap 模块来源定位实际产物，避免哈希文件名变化或仅量入口壳导致误报。
// 八字包含 tyme4ts 与共用计算模块；紫微专用 iztro 不属于八字预算。
const engineChunks = new Set()
const engineFiles = new Map()
const workerEntries = []
const pageOrZiwei = new Map()
for (const file of readdirSync(join(dist, 'assets'))) {
  if (!file.endsWith('.js.map')) continue
  const map = JSON.parse(readFileSync(join(dist, 'assets', file), 'utf8'))
  const asset = `/assets/${file.slice(0, -4)}`
  if (map.sources.some((source) => source.endsWith('/yearly-tool/yearly.worker.ts')))
    workerEntries.push(asset)
  const unexpected = map.sources.find((source) => /\.tsx$|\/iztro\//.test(source))
  if (unexpected) pageOrZiwei.set(asset, unexpected)
  // Worker 单独构建时 sourcemap 的相对路径深度不同，按模块路径识别重复打包，紫微也只能有一份。
  for (const source of map.sources) {
    const modulePath = source.match(/\/(?:packages\/bazi\/src|tyme4ts|iztro)\/.+$/)?.[0]
    if (!modulePath) continue
    const previous = engineFiles.get(modulePath)
    assert(
      !previous || previous === file,
      `${modulePath} 同时出现在 ${previous} 和 ${file}，请让流年 Worker 与页面共用引擎分包`,
    )
    engineFiles.set(modulePath, file)
  }
  const engine = map.sources.some(
    (source) =>
      /\/tyme4ts\//.test(source) ||
      (/\/packages\/bazi\/src\//.test(source) && !source.endsWith('/ziwei.ts')),
  )
  if (engine) engineChunks.add(asset)
}

// 线程没有页面 DOM，不能静态引入页面组件。紫微也应留到用户填了时辰后再加载。
assert.equal(workerEntries.length, 1, '请保留唯一的流年 Worker 分包并生成 sourcemap')
const workerShell = staticClosure(dist, workerEntries)
for (const asset of workerShell) {
  const unexpected = pageOrZiwei.get(asset)
  assert(!unexpected, `流年 Worker 静态加载了 ${unexpected}，请将页面组件与紫微移出线程入口`)
}

// 从两个入口分别追踪静态与动态依赖。页面导入线程模块只取地址，线程后续加载的分包单独计量。
function reachable(entries, exclude) {
  const seen = new Set()
  let pending = entries
  while (pending.length) {
    const group = staticClosure(dist, pending).filter((file) => !seen.has(file))
    for (const file of group) seen.add(file)
    pending = entryDynamicImports(dist, group).filter((file) => file !== exclude && !seen.has(file))
  }
  return seen
}

const limitBytes = 90 * 1024
function checkGroup(label, graph, shell = []) {
  const engine = [...engineChunks].filter((asset) => graph.has(asset))
  assert(engine.length, `${label}未找到八字引擎，请检查入口依赖与 sourcemap`)
  // 线程入口与运行时也计入线程预算，避免新代码在引擎分包之外增长。
  const chunks = [...new Set([...engine, ...shell])].map((asset) => ({
    file: asset,
    gzipBytes: gzipSync(readFileSync(join(dist, asset))).length,
  }))
  const gzipBytes = chunks.reduce((sum, chunk) => sum + chunk.gzipBytes, 0)
  assert(
    gzipBytes <= limitBytes,
    `${label}八字引擎 gzip ${gzipBytes} bytes 超过 90 KiB，请检查分包和重复依赖`,
  )
  return { chunks, gzipBytes }
}

const pages = reachable(
  entryScripts(readFileSync(join(dist, 'index.html'), 'utf8')),
  workerEntries[0],
)
const worker = reachable(workerEntries)
for (const asset of engineChunks)
  assert(
    pages.has(asset) || worker.has(asset),
    `八字分包 ${asset} 未纳入主线程或后台线程，请检查入口依赖`,
  )
console.log(
  JSON.stringify(
    {
      htmlPages: files.length,
      baziToolPages: expected.length,
      conceptPages: conceptFiles.length,
      hreflang: 'passed',
      main: checkGroup('主线程', pages),
      worker: checkGroup('后台线程', worker, workerShell),
      limitBytes,
    },
    null,
    2,
  ),
)
