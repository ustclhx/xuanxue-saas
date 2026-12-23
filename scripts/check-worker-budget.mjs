// Worker 服务端预算（docs/ci.md §3）：web、jobs 与分享卡渲染 Worker 的生产构建产物 gzip 体积与本机启动耗时上限。
// 先用 `pnpm build` 的产物 `wrangler deploy --dry-run --outfile` 打出与上传内容相同的包（不从源码重新打包），
// 再用官方的 `wrangler check startup --worker` 在本机 workerd 里执行入口模块的顶层代码并记录 CPU 剖析；
// 体积与启动耗时按 wrangler 的同一算法从包与剖析文件算出。
// 同一份上传包还在本机 workerd 里核对默认导出至少有一个平台认的处理函数（fetch、scheduled、queue 等），否则上传会被拒。
// 上限在 scripts/worker-budget.json（单位 KiB 与毫秒，某个 Worker 写 null 只报告不检查；本仓库的守卫 check-worker-budget-debt.mjs 拒绝 null）。
// 用法：先 `pnpm build`，再 `pnpm check:worker-budget`；加 `--report` 时通过预算也列出最大模块、按来源的 gzip 估算与启动耗时最多的脚本。
// 剖析文件写到 test-results/worker-budget/<worker>.cpuprofile（取启动耗时最小的那次）。
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { isMain } from './lib/is-main.mjs'

const root = resolve(import.meta.dirname, '..')

/** 平台限制：未压缩体积 64 MiB、启动 1 秒（https://developers.cloudflare.com/workers/platform/limits/ ，2026-12-18 核对） */
export const PLATFORM_SIZE_KIB = 64 * 1024
export const PLATFORM_STARTUP_MS = 1000

/**
 * 各 Worker 的构建产物：web 用 Vite 生成的部署配置（已打包，no_bundle）；jobs 用 `wrangler deploy --outdir dist`
 * 打好的 dist/index.js 加 --no-bundle，不从源码重新打包（构建缓存命中的干净工作区没有插件生成文件，重新打包会失败）。
 * outDir 是产物目录，其中的 JS 与同名 .map 用于按来源包汇总（上传包里不带 source map）。
 */
export const WORKERS = {
  web: {
    dir: 'apps/web',
    config: 'dist/server/wrangler.json',
    script: null,
    outDir: 'dist/server',
  },
  jobs: { dir: 'apps/jobs', config: null, script: 'dist/index.js', outDir: 'dist' },
  // 项目改动：分享卡渲染 Worker（openspec web-worker-slim 决策 2），构建产物同 jobs 的做法
  'share-renderer': {
    dir: 'apps/share-renderer',
    config: null,
    script: 'dist/worker/index.js',
    outDir: 'dist/worker',
  },
}

/**
 * 项目改动：web 上传包不得含分享卡渲染引擎与字体（share-cards「web 包不含渲染引擎」，渲染在 apps/share-renderer）。
 * 以构建的模块来源为准：上传包里每个 JS 模块的 source map `sources`（Vite 构建列出每个被打进来的源文件，
 * 字体被内嵌成 JS 时也列出字体文件本身，如 `NotoSansSC-Regular.otf?inline`）出现渲染引擎包、渲染 Worker 的
 * 实现文件或字体文件即失败；另按模块名查独立的 WASM 与字体文件，按代码查引擎特有字符串作补充。
 */
export const FORBIDDEN_IN_WORKER = {
  web: {
    names: [/resvg/i, /yoga[^/]*\.wasm$/i, /\.woff[^/]*\.bin$/i, /\.(?:otf|ttf|woff2?)$/i],
    code: ['cf-workers-og:', 'satori_cp-'],
    sources: [
      /(?:^|[\\/])node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?(?:satori|@resvg[\\/][^\\/]+|resvg[^\\/]*|yoga-layout|yoga-wasm-web|cf-workers-og)[\\/]/i,
      /(?:^|[\\/])share-renderer[\\/]src[\\/](?!protocol\.ts$)/,
      // `?url` 导入只把文件地址写进 JS（站点自己的网页字体就是这样引用的），不含字体字节
      /\.(?:otf|ttf|woff2?)(?:\?(?!url$)|$)/i,
      /\.woff[^\\/]*\.bin(?:\?(?!url$)|$)/i,
      /(?:^|[\\/])fonts[\\/]share-card[\\/]/,
    ],
  },
}

/** 上传包里不该出现的模块：返回 `模块名（原因）` 列表，空数组即通过 */
export function forbiddenModules(name, modules) {
  const rule = FORBIDDEN_IN_WORKER[name]
  if (!rule) return []
  const hits = []
  for (const module of modules) {
    const byName = rule.names.find((pattern) => pattern.test(module.name))
    if (byName) {
      hits.push(`${module.name}（模块名匹配 ${byName}）`)
      continue
    }
    if (!/\.[cm]?js$/.test(module.name) || !module.bytes) continue
    const text = module.bytes.toString('utf8')
    const marker = rule.code.find((item) => text.includes(item))
    if (marker) hits.push(`${module.name}（含 ${marker}）`)
  }
  return hits
}

// 只有 import / export 语句的转发模块（Rolldown 为拆分块生成的入口桥接），不含任何自己的代码
const BRIDGE_STATEMENT =
  /\s*(?:import\s*(?:[^;"']*?\s*from\s*)?"[^"]+"|export\s*(?:\*(?:\s*as\s*[\w$]+)?|\{[^}]*\})(?:\s*from\s*"[^"]+")?)\s*;?/gy
// 构建插件生成的虚拟模块（Rolldown 的 `//#region \0…` 区块：运行时辅助、TanStack Start 路由与服务端函数清单）
const VIRTUAL_REGION = /^\/\/#region \\0[^\n]*\n[\s\S]*?^\/\/#endregion[^\n]*$/gm

/**
 * 没有 source map 也可以放过的模块：纯转发桥接，或全部代码都在构建插件生成的虚拟模块区块里。
 * 两者都不可能带进渲染引擎或字体的字节（内嵌字体在 Rolldown 输出里是 `//#region ../X.otf?inline`，不以 \0 开头）。
 */
export function isGeneratedBridge(code) {
  const rest = code.replace(VIRTUAL_REGION, '').replace(/^\/\/#(?:region|endregion)\b.*$/gm, '')
  BRIDGE_STATEMENT.lastIndex = 0
  let index = 0
  while (index < rest.length) {
    BRIDGE_STATEMENT.lastIndex = index
    const match = BRIDGE_STATEMENT.exec(rest)
    if (!match || match[0].length === 0) break
    index = BRIDGE_STATEMENT.lastIndex
  }
  return rest.slice(index).trim() === ''
}

/**
 * 按构建来源核对：`dir` 是构建产物目录（模块名相对它），读每个 JS 模块的同名 .map。
 * 每个上传的 JS 模块都必须有可读的 source map（带 `sources` 数组），否则报错——单个模块缺映射时
 * 它内嵌的字体或引擎代码会被静默跳过；只有纯生成的桥接模块（isGeneratedBridge）可以没有。
 */
export function forbiddenSources(name, modules, dir) {
  const rule = FORBIDDEN_IN_WORKER[name]
  if (!rule?.sources) return []
  const hits = []
  for (const { name: moduleName, bytes } of modules) {
    if (!/\.[cm]?js$/.test(moduleName)) continue
    const file = join(dir, moduleName)
    let map = null
    try {
      map = JSON.parse(readFileSync(`${file}.map`, 'utf8'))
    } catch {}
    if (!Array.isArray(map?.sources)) {
      const code = bytes ?? (existsSync(file) ? readFileSync(file) : null)
      if (code && isGeneratedBridge(code.toString('utf8'))) continue
      hits.push(
        `${moduleName}（${map ? 'source map 缺少 sources' : '没有可读的 source map'}，无法按构建来源核对：` +
          '确认构建开着 sourcemap 且 .map 与模块一同输出；若它是新的生成桥接代码，按其形状扩展 isGeneratedBridge）',
      )
      continue
    }
    for (const source of map.sources) {
      const pattern = rule.sources.find((item) => item.test(String(source)))
      if (pattern) hits.push(`${moduleName}（来源 ${source}）`)
    }
  }
  return hits
}

/**
 * 平台认的处理函数（[Handlers](https://developers.cloudflare.com/workers/runtime-apis/handlers/)，2026-12-22 核对）。
 * 默认导出一个都没有时，上传会被拒绝（错误码 10068 "The uploaded script has no registered event handlers"），
 * dry-run、本地开发与启动检查都不报；只有自定义 RPC 方法的 WorkerEntrypoint 就是这样被拒的。
 */
export const PLATFORM_HANDLERS = [
  'fetch',
  'scheduled',
  'queue',
  'email',
  'tail',
  'tailStream',
  'trace',
  'alarm',
  'connect',
]

/** 默认导出上的方法名里没有平台处理函数时返回说明，否则 null */
export function handlerProblem(name, methods) {
  if (methods.some((method) => PLATFORM_HANDLERS.includes(method))) return null
  return (
    `${name} 构建产物的默认导出没有平台认的处理函数（现有：${methods.join('、') || '无'}），` +
    `Cloudflare 会以错误码 10068 拒绝上传。给默认导出加上 fetch()（没有公开入口时一律返回 404，见 ` +
    `apps/share-renderer/src/index.ts），或加实际要用的 ${PLATFORM_HANDLERS.slice(1, 3).join(' / ')} 等处理函数`
  )
}

const MODULE_TYPES = {
  'application/javascript+module': 'esm',
  'application/javascript': 'cjs',
  'application/wasm': 'wasm',
  'application/json': 'json',
  'text/plain': 'text',
  'application/octet-stream': 'data',
}

// 在本机 workerd 里加载上传包，读默认导出上可调用的方法名：类读原型链（到 WorkerEntrypoint 等平台基类为止），对象读自身与原型。
// 每个名字只看离对象最近的那一层定义（子类覆盖父类，同名的非函数会遮住继承来的方法）；只计值为函数的数据属性，
// getter 不调用、不计入（平台按值取处理函数，getter 返回什么在探针里无从确认，宁可报出来让人改成普通方法）。
const HANDLER_PROBE = (main) => `import worker from './${main}'
import { DurableObject, WorkerEntrypoint, WorkflowEntrypoint } from 'cloudflare:workers'
export default {
  fetch() {
    const stop = new Set([Object.prototype, Function.prototype, WorkerEntrypoint.prototype, DurableObject.prototype, WorkflowEntrypoint.prototype])
    const seen = new Set()
    const methods = []
    for (let p = typeof worker === 'function' ? worker.prototype : worker; p && !stop.has(p); p = Object.getPrototypeOf(p))
      for (const key of Object.getOwnPropertyNames(p)) {
        if (key === 'constructor' || seen.has(key)) continue
        seen.add(key)
        const descriptor = Object.getOwnPropertyDescriptor(p, key)
        if ('value' in descriptor && typeof descriptor.value === 'function') methods.push(key)
      }
    return Response.json(methods)
  },
}
`

/** 探针单次上限：本机 workerd 启动并加载上传包通常不到 1 秒，卡住时给出明确错误而不是等 CI 作业超时 */
export const HANDLER_PROBE_TIMEOUT_MS = 60_000

/**
 * 上传包（`wrangler deploy --outfile` 的 multipart）默认导出上可调用的方法名。用该 Worker 自己的 wrangler 带的 Miniflare 在本机
 * workerd 里加载全部模块（与上传同一份），另加一个探针模块作入口，不绑定任何资源、不发外部请求。
 */
export async function defaultExportMethods(form, workerDir, bin = wranglerBin(workerDir)) {
  const metadata = form.get('metadata')
  const meta = JSON.parse(typeof metadata === 'string' ? metadata : await metadata.text())
  const modules = {}
  for (const [name, entry] of form.entries()) {
    if (name === 'metadata' || !(entry instanceof Blob)) continue
    const type = MODULE_TYPES[entry.type]
    if (!type) continue
    modules[name] = { type, contents: new Uint8Array(await entry.arrayBuffer()) }
  }
  modules['__handler_probe.mjs'] = { type: 'esm', contents: HANDLER_PROBE(meta.main_module) }
  // 与本次打包用同一个 wrangler 带的 Miniflare（bin 是 node_modules/.bin/wrangler）
  const wranglerPackage = realpathSync(join(dirname(bin), '../wrangler/package.json'))
  const { Miniflare } = createRequire(wranglerPackage)('miniflare')
  const miniflare = new Miniflare({
    workers: [
      {
        config: {
          name: 'handler-probe',
          compatibilityDate: meta.compatibility_date,
          compatibilityFlags: meta.compatibility_flags ?? [],
          manifest: { mainModule: '__handler_probe.mjs', modules },
        },
      },
    ],
  })
  try {
    let timer
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`默认导出探针 ${HANDLER_PROBE_TIMEOUT_MS} ms 内没有返回`)),
        HANDLER_PROBE_TIMEOUT_MS,
      )
    })
    const response = await Promise.race([
      miniflare.dispatchFetch('http://handler-probe/'),
      timeout,
    ]).finally(() => clearTimeout(timer))
    if (!response.ok) throw new Error(`探针返回 ${response.status}：${await response.text()}`)
    return await response.json()
  } finally {
    await miniflare.dispose()
  }
}

/** 启动耗时在执行机之间、同一包多次之间波动很大（同一包 5 次 92–175 ms），测 3 次取最小值 */
export const STARTUP_RUNS = 3

/** 生成上传包的 wrangler 参数：有 script 时用构建产物并跳过打包 */
export function bundleArgs({ config, script }, bundleFile) {
  return [
    'deploy',
    ...(script ? [script, '--no-bundle'] : []),
    ...(config ? ['-c', config] : []),
    '--dry-run',
    `--outfile=${bundleFile}`,
  ]
}

const KIB = 1024

/** 解析 `wrangler deploy --outfile` 写出的 multipart 包（首行是 `--<boundary>`），与 wrangler 自己的解析一致 */
export async function parseWorkerBundle(buffer) {
  const firstLine = buffer.indexOf(10)
  const boundary = buffer.subarray(2, firstLine).toString().trim()
  const response = new Response(buffer, {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  })
  return response.formData()
}

/** 上传包里的模块（不含 metadata 与 source map）及其字节 */
export async function bundleModules(form) {
  const modules = []
  for (const [name, entry] of form.entries()) {
    if (name === 'metadata' || !(entry instanceof Blob)) continue
    if (entry.type === 'application/source-map') continue
    modules.push({ name, bytes: Buffer.from(await entry.arrayBuffer()) })
  }
  return modules
}

/**
 * 包体积：与 wrangler deploy 打印 `Total Upload` 的算法相同——其余模块按包内顺序在前、入口模块
 * （metadata.main_module）在最后，拼接后整体 gzip；metadata 与 source map 不计入。
 * modules 是逐个模块的原始与 gzip 大小，用于列出最大的几个。
 */
export async function bundleSizes(form) {
  const metadata = form.get('metadata')
  const main = JSON.parse(
    typeof metadata === 'string' ? metadata : await metadata.text(),
  ).main_module
  const modules = []
  for (const [name, entry] of form.entries()) {
    if (name === 'metadata' || !(entry instanceof Blob)) continue
    if (entry.type === 'application/source-map') continue
    const bytes = Buffer.from(await entry.arrayBuffer())
    modules.push({ name, size: bytes.length, gzipSize: gzipSync(bytes).length, bytes })
  }
  const ordered = [
    ...modules.filter(({ name }) => name !== main),
    ...modules.filter(({ name }) => name === main),
  ]
  const all = Buffer.concat(ordered.map(({ bytes }) => bytes))
  return {
    size: all.length,
    gzipSize: gzipSync(all).length,
    // 拼接顺序（与 wrangler deploy 一致），测试据此核对，不依赖压缩结果
    order: ordered.map(({ name }) => name),
    modules: modules.map(({ bytes: _, ...module }) => module),
  }
}

/** 启动剖析摘要：与 wrangler 的 summarizeStartupProfile 相同，活跃时间 = 采样总时长 − (idle) */
export function summarizeProfile(profile) {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]))
  const samples = profile.samples ?? []
  let sampled = 0
  let idle = 0
  const byScript = new Map()
  for (const [index, delta] of (profile.timeDeltas ?? []).entries()) {
    sampled += delta
    const frame = nodes.get(samples[index])?.callFrame
    if (frame?.functionName === '(idle)') {
      idle += delta
      continue
    }
    // 按脚本文件汇总自身耗时：web 的分包名（如 assets/schemas-xxx.js）能看出是哪块代码
    const script = frame?.url ? frame.url.replace(/^.*?\/(?=assets\/|[^/]+$)/, '') : '(运行时)'
    byScript.set(script, (byScript.get(script) ?? 0) + delta)
  }
  return {
    activeMs: (sampled - idle) / 1000,
    byScript: [...byScript]
      .map(([script, micros]) => ({ script, ms: micros / 1000 }))
      .sort((a, b) => b.ms - a.ms),
  }
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** source map 中的源文件归到包：node_modules 下按包名，仓库内按 packages/x、plugins/x、apps/x/src/<目录>/<子目录> */
export function sourceGroup(source) {
  if (/^[a-z][a-z\d+.-]*:/i.test(source)) return source.split('/').slice(0, 3).join('/')
  const path = source.replace(/\\/g, '/').replace(/\?.*$/, '')
  // pnpm 的目录名就是包名（`@scope+name@版本_…`）；包内自带的 source map 可能把路径指到 node_modules/src 这类不存在的位置
  const pnpm = path.match(/node_modules\/\.pnpm\/((?:@[^+/]+\+)?[^@/]+)@/)
  if (pnpm) return pnpm[1].replace('+', '/')
  const nm = path.lastIndexOf('node_modules/')
  if (nm >= 0) {
    const rest = path.slice(nm + 'node_modules/'.length).split('/')
    return rest[0]?.startsWith('@') ? `${rest[0]}/${rest[1]}` : (rest[0] ?? path)
  }
  // 内容集合生成物按集合归类（apps/web/.content-collections/generated/allTarots.js → content-collections/allTarots）
  const collection = path.match(/\.content-collections\/generated\/([^/.]+)/)
  if (collection) return `content-collections/${collection[1]}`
  const parts = path.replace(/^(?:\.\.?\/)+/, '').split('/')
  const index = parts.findIndex((part) => ['apps', 'packages', 'plugins'].includes(part))
  if (index < 0) return parts.slice(0, 2).join('/')
  const depth = parts[index] === 'apps' ? 5 : 2
  return parts.slice(index, index + Math.min(depth, parts.length - index - 1)).join('/')
}

/**
 * 按 source map 把生成代码切片归到源包：返回 源包 → 切片列表（生成代码原文）。
 * source map 的列号按 UTF-16 计，切片按列号截取字符串，字节数另按 UTF-8 计。
 */
export function slicesBySource(code, map, resolveSource = (source) => source) {
  const slices = new Map()
  const lines = code.split('\n')
  let source = 0
  for (const [lineIndex, mappingLine] of map.mappings.split(';').entries()) {
    const line = lines[lineIndex] ?? ''
    const segments = []
    let column = 0
    for (const segment of mappingLine.split(',')) {
      if (!segment) continue
      const fields = []
      let value = 0
      let shift = 0
      for (const char of segment) {
        const digit = BASE64.indexOf(char)
        value += (digit & 31) << shift
        if (digit & 32) shift += 5
        else {
          fields.push(value & 1 ? -(value >>> 1) : value >>> 1)
          value = 0
          shift = 0
        }
      }
      column += fields[0]
      if (fields.length >= 4) source += fields[1]
      segments.push({ column, source: fields.length >= 4 ? source : -1 })
    }
    for (const [index, { column: start, source: sourceIndex }] of segments.entries()) {
      const end = segments[index + 1]?.column ?? line.length
      if (sourceIndex < 0 || end <= start) continue
      const group = sourceGroup(resolveSource(map.sources[sourceIndex] ?? '(未知)'))
      const list = slices.get(group) ?? []
      list.push(line.slice(start, end))
      slices.set(group, list)
    }
  }
  return slices
}

/** 按 source map 把生成代码的字节数归到源包（原始字节，未压缩），找出是谁让包变大 */
export function bytesBySource(code, map, resolveSource) {
  const totals = new Map()
  for (const [group, list] of slicesBySource(code, map, resolveSource))
    totals.set(
      group,
      list.reduce((sum, slice) => sum + Buffer.byteLength(slice), 0),
    )
  return totals
}

/**
 * 按来源汇总：size 是原始字节，gzipSize 是该来源全部切片拼接后单独 gzip 的估算。
 * 分组单独压缩的合计不等于整包 gzip（整包跨模块共享字典），只用于看占比与估算移出某来源能省多少。
 */
export function groupTotals(slicesByGroup) {
  return [...slicesByGroup]
    .map(([group, list]) => {
      const bytes = Buffer.from(list.join('\n'))
      return { group, size: bytes.length, gzipSize: gzipSync(bytes).length }
    })
    .sort((a, b) => b.gzipSize - a.gzipSize || b.size - a.size)
}

/** 包内 JS 模块按源包汇总（按 gzip 估算排序）：读构建目录里同名文件及其 .map，没有 source map 的模块不计入 */
export function sourceTotals(modules, dir) {
  const slices = new Map()
  for (const { name } of modules) {
    const file = join(dir, name)
    if (!/\.[cm]?js$/.test(name) || !existsSync(`${file}.map`) || !existsSync(file)) continue
    let map
    try {
      map = JSON.parse(readFileSync(`${file}.map`, 'utf8'))
    } catch {
      continue
    }
    if (typeof map.mappings !== 'string' || !Array.isArray(map.sources)) continue
    // map 里的源文件路径相对 map 所在目录，换成相对仓库根，仓库内源码才能按 apps/packages/plugins 归类。
    // 不用 sourceRoot：wrangler 打包的 jobs 写的是输出目录名，叠加后路径反而错位
    const toRepo = (source) =>
      /^[a-z][a-z\d+.-]*:/i.test(source) ? source : relative(root, resolve(dirname(file), source))
    for (const [group, list] of slicesBySource(readFileSync(file, 'utf8'), map, toRepo))
      slices.set(group, [...(slices.get(group) ?? []), ...list])
  }
  return groupTotals(slices)
}

/** 与上限比较，返回超出项 { kind: 'size' | 'startup', message }（空数组即通过）；budget 为 null 时只检查平台限制 */
export function budgetFailures(name, { sizeKiB, gzipKiB, startupMs }, budget) {
  const failures = []
  if (sizeKiB > PLATFORM_SIZE_KIB)
    failures.push({
      kind: 'size',
      message: `${name} 未压缩 ${sizeKiB.toFixed(2)} KiB，超过平台上限 ${PLATFORM_SIZE_KIB} KiB（64 MiB），部署会被拒绝`,
    })
  if (budget && gzipKiB > budget.gzipKiB)
    failures.push({
      kind: 'size',
      message: `${name} gzip ${gzipKiB.toFixed(2)} KiB，超出上限 ${budget.gzipKiB} KiB（scripts/worker-budget.json）`,
    })
  if (budget && startupMs > budget.startupMs)
    failures.push({
      kind: 'startup',
      message: `${name} 本机启动 ${startupMs.toFixed(1)} ms，超出上限 ${budget.startupMs} ms（scripts/worker-budget.json；平台上限 ${PLATFORM_STARTUP_MS} ms）`,
    })
  return failures
}

/** 读取并校验上限文件：每个 Worker 为 null 或 { gzipKiB, startupMs } 正数 */
export function readBudgets(file = join(root, 'scripts/worker-budget.json')) {
  const budgets = JSON.parse(readFileSync(file, 'utf8'))
  for (const name of Object.keys(WORKERS)) {
    const budget = budgets[name]
    if (budget === null) continue
    if (
      typeof budget !== 'object' ||
      !(budget.gzipKiB > 0) ||
      !(budget.startupMs > 0) ||
      Object.keys(budget).some((key) => !['gzipKiB', 'startupMs'].includes(key))
    )
      throw new Error(
        `${file}：${name} 应为 null 或 { "gzipKiB": 正数, "startupMs": 正数 }，实际为 ${JSON.stringify(budget)}`,
      )
  }
  return budgets
}

function wranglerBin(dir) {
  return join(root, dir, 'node_modules/.bin/wrangler')
}

function wrangler(dir, args, bin = wranglerBin(dir)) {
  const cwd = resolve(root, dir)
  const result = spawnSync(bin, args, {
    cwd,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', FORCE_COLOR: '0' },
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.status !== 0) {
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim().split('\n').slice(-30)
    throw new Error(
      `${dir}: wrangler ${args.join(' ')} 失败（退出码 ${result.status}）\n${output.join('\n')}`,
    )
  }
}

/** 打包一次、测启动 runs 次；startupMs 取最小值，startupRuns 是每次的实测值，剖析文件保留最小的那次 */
export async function measure(name, worker, outDir, { runs = STARTUP_RUNS, bin } = {}) {
  const { dir, config } = worker
  const configArgs = config ? ['-c', config] : []
  const bundleFile = join(outDir, `${name}.bundle`)
  const profileFile = join(outDir, `${name}.cpuprofile`)
  wrangler(dir, bundleArgs(worker, bundleFile), bin)
  const form = await parseWorkerBundle(readFileSync(bundleFile))
  const sizes = await bundleSizes(form)
  const modules = await bundleModules(form)
  const forbidden = [
    ...forbiddenModules(name, modules),
    ...forbiddenSources(name, modules, join(root, worker.dir, worker.outDir)),
  ]
  const handlers = handlerProblem(name, await defaultExportMethods(form, worker.dir, bin))
  let best = null
  const startupRuns = []
  for (let run = 0; run < runs; run += 1) {
    const runFile = join(outDir, `${name}.run${run}.cpuprofile`)
    wrangler(
      dir,
      ['check', 'startup', ...configArgs, `--worker=${bundleFile}`, `--outfile=${runFile}`],
      bin,
    )
    const text = readFileSync(runFile, 'utf8')
    rmSync(runFile)
    const profile = summarizeProfile(JSON.parse(text))
    startupRuns.push(profile.activeMs)
    if (!best || profile.activeMs < best.profile.activeMs) best = { profile, text }
  }
  writeFileSync(profileFile, best.text)
  return {
    sizeKiB: sizes.size / KIB,
    gzipKiB: sizes.gzipSize / KIB,
    startupMs: best.profile.activeMs,
    startupRuns,
    sizes,
    forbidden,
    handlers,
    profile: best.profile,
    profileFile,
  }
}

const kib = (bytes) => `${(bytes / KIB).toFixed(1)} KiB`

function explainSize(name, sizes, dir, log) {
  log(`  ${name} 最大的上传模块（逐个 gzip）：`)
  for (const module of [...sizes.modules].sort((a, b) => b.gzipSize - a.gzipSize).slice(0, 10))
    log(`    · ${module.name}  gzip ${kib(module.gzipSize)}（原始 ${kib(module.size)}）`)
  const groups = sourceTotals(sizes.modules, dir).slice(0, 20)
  if (groups.length > 0) {
    log(
      `  ${name} JS 按来源 gzip 估算（按 source map 切片，每个来源单独 gzip；分组合计不等于整包 gzip，只看占比）：`,
    )
    for (const { group, size, gzipSize } of groups)
      log(`    · ${group}  gzip ${kib(gzipSize)}（原始 ${kib(size)}）`)
  }
}

function explainStartup(name, { profile, profileFile }, log) {
  log(`  ${name} 启动时自身耗时最多的脚本（最快一次）：`)
  for (const { script, ms } of profile.byScript.slice(0, 10))
    log(`    · ${script}  ${ms.toFixed(1)} ms`)
  log(
    `  完整剖析：${profileFile}（拖进 Chrome DevTools 的 Performance 面板或用 VS Code 打开看火焰图）`,
  )
}

if (isMain(import.meta.url)) {
  const report = process.argv.includes('--report')
  const budgets = readBudgets()
  const outDir = join(root, 'test-results/worker-budget')
  mkdirSync(outDir, { recursive: true })
  let failed = false
  for (const [name, worker] of Object.entries(WORKERS)) {
    const result = await measure(name, worker, outDir)
    const budget = budgets[name]
    console.log(
      `${name}：gzip ${result.gzipKiB.toFixed(2)} KiB${budget ? ` / 上限 ${budget.gzipKiB} KiB` : ''}，` +
        `未压缩 ${result.sizeKiB.toFixed(2)} KiB / 平台上限 ${PLATFORM_SIZE_KIB} KiB；` +
        `本机启动 ${result.startupMs.toFixed(1)} ms${budget ? ` / 上限 ${budget.startupMs} ms` : ''}` +
        `（${STARTUP_RUNS} 次取最小，各次 ${result.startupRuns.map((ms) => ms.toFixed(1)).join(' / ')} ms）`,
    )
    const failures = budgetFailures(name, result, budget)
    for (const hit of result.forbidden)
      failures.push({
        kind: 'forbidden',
        message: `${name} 上传包含有不该有的模块 ${hit}：分享卡渲染引擎与字体只放在 apps/share-renderer（docs/share-cards.md）`,
      })
    if (result.handlers) failures.push({ kind: 'handlers', message: result.handlers })
    if (failures.length > 0) failed = true
    for (const { message } of failures) console.error(`Worker 预算检查失败：${message}`)
    const dir = join(root, worker.dir, worker.outDir)
    if (report || failures.some(({ kind }) => kind === 'size'))
      explainSize(name, result.sizes, dir, failures.length > 0 ? console.error : console.log)
    if (report || failures.some(({ kind }) => kind === 'startup'))
      explainStartup(name, result, failures.length > 0 ? console.error : console.log)
  }
  if (failed) {
    console.error(
      '查谁变大了：在本分支与 main 上分别 `pnpm build && pnpm check:worker-budget --report`，对比两份列表；' +
        '体积多出来的包改为按需 import() 或换更小的库，启动耗时多出来的顶层代码移进请求处理函数或构建期。' +
        '本项目预算只许减少，不要调高 scripts/worker-budget.json：先瘦身（docs/ci.md §3）。',
    )
    process.exitCode = 1
  }
}
