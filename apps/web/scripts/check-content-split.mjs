// 内容正文移出 Worker 包的构建后检查（openspec web-worker-slim tasks 2.2，项目自有）。在 `vite build` 之后运行：
//   1. 正文文件：不看构建写出了什么，而是从源头独立算出应有的文件——登记的每个集合按生成数据逐条
//      （content-index-fields.ts 的 contentDataPath），加上 messages/<语言>/readings-email.json 的每种语言——
//      逐个核对存在且内容相同，`dist/client/_data` 下不能有多余文件；
//   2. 服务端产物：dist/server 的 JS 中搜不到任何一条内容的正文片段（抽样每条的长文本）；
//   3. 客户端产物：dist/client 的每个 JS 都有 sourcemap（缺了就无法检查，直接失败），
//      sourcemap 来源里没有内容集合生成物与服务端读取层（它们只能在服务端）。
// 用法：node scripts/check-content-split.mjs（在 apps/web 下，先构建）。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from '../../../scripts/lib/is-main.mjs'

const WEB_ROOT = fileURLToPath(new URL('..', import.meta.url))
const GENERATED_DIR = join(WEB_ROOT, '.content-collections/generated')

/** 客户端产物不得包含的来源（按 sourcemap 的 sources 判断） */
export const CLIENT_FORBIDDEN_SOURCES = [
  /\.content-collections\/generated\//,
  /src\/server\/content-store\.ts$/,
  /src\/server\/internal-data\.ts$/,
  /messages\/[\w-]+\/readings-email\.json$/,
  // 服务端日志依赖 node:async_hooks，进了浏览器包会在模块加载时抛错
  /packages\/shared\/src\/log\.ts$/,
]

/** 正文字段里够长、只含文字与空格的片段（不含引号与转义，打包后仍原样出现） */
export function bodySnippet(entry, indexFields) {
  const keep = new Set(indexFields)
  const texts = []
  const walk = (value) => {
    if (typeof value === 'string') texts.push(value)
    else if (Array.isArray(value)) for (const item of value) walk(item)
    else if (value && typeof value === 'object') for (const item of Object.values(value)) walk(item)
  }
  for (const [key, value] of Object.entries(entry)) if (!keep.has(key)) walk(value)
  for (const text of texts) {
    const match = /[\p{L}][\p{L} ]{78,}[\p{L}]/u.exec(text)
    if (match) return match[0].slice(0, 100)
  }
  return null
}

function walkFiles(dir, test) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => test(file))
    .map((file) => join(dir, file))
}

/** 客户端 sourcemap 中违规的来源：[{ file, source }] */
export function forbiddenClientSources(maps) {
  const found = []
  for (const [file, map] of maps)
    for (const source of map.sources ?? [])
      if (CLIENT_FORBIDDEN_SOURCES.some((pattern) => pattern.test(String(source))))
        found.push({ file, source })
  return found
}

async function loadGenerated(name) {
  const code = readFileSync(join(GENERATED_DIR, `${name}.js`), 'utf8')
  const url = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`
  return (await import(url)).default
}

/**
 * 打包器自己生成、没有任何源文件的块：rolldown 不为它们输出 sourcemap，也不可能含内容集合。
 * 只放行两类——打包器运行时（按文件名）与纯转出门面（整份只有一条 import 与一条 export）。
 */
const BUNDLER_RUNTIME = /^assets\/(?:rolldown-runtime|preload-helper)-[\w-]+\.js$/
const REEXPORT_FACADE = /^import\{[\w$ ,]+\}from"\.\/[\w.-]+\.js";export\{[\w$ ,]+\};?\s*$/

/** 客户端 JS 中缺少 sourcemap、又不是打包器生成块的文件（相对路径） */
export function missingSourcemaps(jsFiles, mapFiles, readCode) {
  const maps = new Set(mapFiles)
  return jsFiles.filter(
    (file) =>
      !maps.has(`${file}.map`) &&
      !BUNDLER_RUNTIME.test(file) &&
      !REEXPORT_FACADE.test(readCode(file)),
  )
}

/**
 * 应有的正文文件：相对客户端产物目录的路径 → 内容。只从源头计算（生成数据、六语邮件源文件），
 * 不依赖构建写出了什么。
 */
export async function expectedDataFiles() {
  const { CONTENT_INDEX_FIELDS, contentDataPath, contentKey, readingEmailDataPath } = await import(
    './content-index-fields.ts'
  )
  const expected = new Map()
  const entriesByCollection = new Map()
  for (const name of Object.keys(CONTENT_INDEX_FIELDS)) {
    const entries = await loadGenerated(name)
    entriesByCollection.set(name, entries)
    for (const entry of entries)
      expected.set(
        decodeURIComponent(contentDataPath(name, contentKey(entry))).slice(1),
        JSON.stringify(entry),
      )
  }
  const messagesDir = join(WEB_ROOT, 'messages')
  for (const locale of readdirSync(messagesDir)) {
    const source = join(messagesDir, locale, 'readings-email.json')
    if (!existsSync(source)) continue
    expected.set(
      readingEmailDataPath(locale).slice(1),
      JSON.stringify(JSON.parse(readFileSync(source, 'utf8'))),
    )
  }
  return { expected, entriesByCollection, indexFields: CONTENT_INDEX_FIELDS }
}

async function main() {
  const clientDir = join(WEB_ROOT, 'dist/client')
  const serverDir = join(WEB_ROOT, 'dist/server')
  const dataRoot = join(clientDir, '_data')
  const failures = []

  // 1. 正文文件与源头独立算出的清单逐个对应，没有多余文件
  const { expected, entriesByCollection, indexFields } = await expectedDataFiles()
  for (const [path, json] of expected) {
    const file = join(clientDir, path)
    if (!existsSync(file)) failures.push(`缺少正文文件 ${relative(WEB_ROOT, file)}`)
    else if (readFileSync(file, 'utf8') !== json)
      failures.push(`正文文件与源数据不一致：${relative(WEB_ROOT, file)}`)
  }
  const written = walkFiles(dataRoot, () => true)
    .map((file) => relative(clientDir, file))
    .filter((file) => file.endsWith('.json'))
  for (const file of written)
    if (!expected.has(file)) failures.push(`多余的正文文件 dist/client/${file}（源头没有对应条目）`)
  const files = written.length
  const emails = [...expected.keys()].filter((path) => path.startsWith('_data/readings-email/'))
  const snippets = []
  for (const [name, entries] of entriesByCollection)
    for (const entry of entries) {
      const snippet = bodySnippet(entry, indexFields[name])
      if (snippet) snippets.push({ name, snippet })
    }

  // 2. 服务端产物里没有正文
  const serverCode = walkFiles(serverDir, (file) => /\.[cm]?js$/.test(file)).map((file) => [
    file,
    readFileSync(file, 'utf8'),
  ])
  for (const { name, snippet } of snippets) {
    const hit = serverCode.find(([, code]) => code.includes(snippet))
    if (hit)
      failures.push(`服务端产物 ${relative(WEB_ROOT, hit[0])} 含 ${name} 的正文：「${snippet}」`)
  }

  // 3. 客户端产物里没有内容集合与读取层；每个 JS 都要有 sourcemap，否则检查形同虚设
  const jsFiles = walkFiles(clientDir, (file) => file.endsWith('.js')).map((file) =>
    relative(clientDir, file),
  )
  const mapFiles = walkFiles(clientDir, (file) => file.endsWith('.js.map')).map((file) =>
    relative(clientDir, file),
  )
  if (mapFiles.length === 0)
    failures.push(
      '客户端产物没有任何 sourcemap：无法检查打包来源（vite.config.ts 的 build.sourcemap）',
    )
  for (const file of missingSourcemaps(jsFiles, mapFiles, (file) =>
    readFileSync(join(clientDir, file), 'utf8'),
  ))
    failures.push(`客户端产物 ${file} 缺少 sourcemap，无法检查打包来源`)
  const maps = walkFiles(clientDir, (file) => file.endsWith('.js.map')).map((file) => [
    relative(WEB_ROOT, file),
    JSON.parse(readFileSync(file, 'utf8')),
  ])
  for (const { file, source } of forbiddenClientSources(maps))
    failures.push(`客户端产物 ${file} 打包了 ${source}`)

  if (failures.length > 0) {
    console.error(
      `内容正文拆分检查失败（web-worker-slim）：\n${failures.map((line) => `  - ${line}`).join('\n')}\n` +
        '服务端只经 src/server/content-store.ts 读取内容：同步代码只用索引字段，正文用 await loadContent()；' +
        '新增集合在 scripts/content-index-fields.ts 登记索引字段；客户端组件不要导入 content-store。',
    )
    process.exitCode = 1
    return
  }
  console.log(
    `内容正文拆分检查通过：${files} 个正文文件（含 ${emails.length} 种语言的解锁邮件），服务端产物中抽查 ${snippets.length} 条正文片段均不存在，客户端产物不含内容集合`,
  )
}

if (isMain(import.meta.url)) await main()
