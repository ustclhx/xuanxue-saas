// 内容正文移出 Worker 包的构建后检查（openspec web-worker-slim tasks 2.2，项目自有）。在 `vite build` 之后运行：
//   1. 正文文件：dist/client/_data/content/<集合>/… 的文件数等于服务端读取的各集合条目数之和，内容与生成数据逐字段相同；
//   2. 服务端产物：dist/server 的 JS 中搜不到任何一条内容的正文片段（抽样每条的长文本）；
//   3. 客户端产物：dist/client 的 sourcemap 来源里没有内容集合生成物与服务端读取层（它们只能在服务端）。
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

async function main() {
  const { CONTENT_INDEX_FIELDS, contentDataPath, contentKey } = await import(
    './content-index-fields.ts'
  )
  const clientDir = join(WEB_ROOT, 'dist/client')
  const serverDir = join(WEB_ROOT, 'dist/server')
  const dataDir = join(clientDir, '_data/content')
  const failures = []
  if (!existsSync(dataDir))
    failures.push('缺少 dist/client/_data/content：content-split 插件没有写出正文文件')

  // 1. 正文文件与生成数据逐条对应
  const snippets = []
  let expected = 0
  for (const name of existsSync(dataDir) ? readdirSync(dataDir) : []) {
    if (!Object.hasOwn(CONTENT_INDEX_FIELDS, name)) {
      failures.push(`正文目录 ${name} 不是登记的集合`)
      continue
    }
    const entries = await loadGenerated(name)
    expected += entries.length
    for (const entry of entries) {
      const file = join(clientDir, decodeURIComponent(contentDataPath(name, contentKey(entry))))
      if (!existsSync(file)) {
        failures.push(`缺少正文文件 ${relative(WEB_ROOT, file)}`)
        continue
      }
      const written = readFileSync(file, 'utf8')
      if (written !== JSON.stringify(entry))
        failures.push(`正文文件与生成数据不一致：${relative(WEB_ROOT, file)}`)
      const snippet = bodySnippet(entry, CONTENT_INDEX_FIELDS[name])
      if (snippet) snippets.push({ name, snippet })
    }
  }
  const files = walkFiles(dataDir, (file) => file.endsWith('.json')).length
  if (files !== expected) failures.push(`正文文件 ${files} 个，各集合条目合计 ${expected} 条`)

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

  // 3. 客户端产物里没有内容集合与读取层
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
    `内容正文拆分检查通过：${files} 个正文文件，服务端产物中抽查 ${snippets.length} 条正文片段均不存在，客户端产物不含内容集合`,
  )
}

if (isMain(import.meta.url)) await main()
