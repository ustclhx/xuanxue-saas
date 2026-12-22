import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import {
  budgetFailures,
  bundleArgs,
  bundleSizes,
  bytesBySource,
  defaultExportMethods,
  forbiddenModules,
  forbiddenSources,
  groupTotals,
  handlerProblem,
  isGeneratedBridge,
  measure,
  PLATFORM_SIZE_KIB,
  parseWorkerBundle,
  readBudgets,
  sourceGroup,
  sourceTotals,
  summarizeProfile,
  WORKERS,
} from './check-worker-budget.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

/** 与 `wrangler deploy --outfile` 相同的 multipart 包 */
async function bundle(entries) {
  const form = new FormData()
  for (const [name, content, type] of entries)
    form.append(name, new Blob([content], { type }), name)
  return Buffer.from(await new Response(form).arrayBuffer())
}

test('包体积按 wrangler deploy 的算法：其余模块在前、入口在最后，不含 metadata 与 source map', async () => {
  const index = 'import "./assets/a.js"\nexport default { fetch() { return new Response("ok") } }\n'
  const a = 'export const a = "a".repeat(1000)\n'
  const b = 'export const b = [1, 2, 3].map(String)\n'
  const wasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])
  const sizes = await bundleSizes(
    await parseWorkerBundle(
      await bundle([
        ['metadata', '{"main_module":"index.js"}', 'application/json'],
        ['index.js', index, 'application/javascript+module'],
        ['assets/a.js', a, 'application/javascript+module'],
        ['assets/b.js', b, 'application/javascript+module'],
        ['assets/x.wasm', wasm, 'application/wasm'],
        ['index.js.map', '{"version":3}', 'application/source-map'],
      ]),
    ),
  )
  const joined = Buffer.concat([Buffer.from(a), Buffer.from(b), wasm, Buffer.from(index)])
  assert.equal(sizes.size, joined.length)
  assert.equal(sizes.gzipSize, gzipSync(joined).length)
  // 直接核对拼接顺序：入口在最后，metadata 与 source map 不参与（不依赖压缩结果碰巧不同）
  assert.deepEqual(sizes.order, ['assets/a.js', 'assets/b.js', 'assets/x.wasm', 'index.js'])
  assert.deepEqual(
    sizes.modules.map(({ name }) => name),
    ['index.js', 'assets/a.js', 'assets/b.js', 'assets/x.wasm'],
  )
})

test('jobs 用构建产物生成上传包（--no-bundle），web 用 Vite 写出的部署配置', () => {
  assert.deepEqual(bundleArgs(WORKERS.jobs, '/tmp/jobs.bundle'), [
    'deploy',
    'dist/index.js',
    '--no-bundle',
    '--dry-run',
    '--outfile=/tmp/jobs.bundle',
  ])
  assert.deepEqual(bundleArgs(WORKERS.web, '/tmp/web.bundle'), [
    'deploy',
    '-c',
    'dist/server/wrangler.json',
    '--dry-run',
    '--outfile=/tmp/web.bundle',
  ])
})

test('分享卡渲染 Worker 同 jobs 用构建产物生成上传包', () => {
  assert.deepEqual(bundleArgs(WORKERS['share-renderer'], '/tmp/r.bundle'), [
    'deploy',
    'dist/worker/index.js',
    '--no-bundle',
    '--dry-run',
    '--outfile=/tmp/r.bundle',
  ])
})

test('web 上传包含分享卡渲染引擎或字体时报出（web-worker-slim），其他 Worker 不查', () => {
  const module = (name, text = '') => ({ name, bytes: Buffer.from(text) })
  const clean = [module('index.js', 'export default {}'), module('assets/router-a.js', 'x')]
  assert.deepEqual(forbiddenModules('web', clean), [])
  const hits = forbiddenModules('web', [
    ...clean,
    module('assets/dd4d-resvg.wasm'),
    module('assets/a5d4-yoga.wasm'),
    module('assets/inter-latin-400-normal.woff-x.bin'),
    module('assets/NotoSansSC-Regular.otf'),
    module('assets/og.js', 'throw new Error("cf-workers-og: expected resvg.wasm")'),
    module('assets/layout.js', 'const id = `satori_cp-${n}`'),
  ])
  assert.equal(hits.length, 6, hits.join('\n'))
  assert.deepEqual(forbiddenModules('share-renderer', [module('x-resvg.wasm')]), [])
})

test('web 按构建来源核对：渲染引擎包、渲染 Worker 实现与字体文件都算，?url 引用与 protocol.ts 不算', () => {
  const dir = mkdtempSync(join(tmpdir(), 'worker-budget-sources-'))
  try {
    const write = (name, sources) => {
      writeFileSync(join(dir, name), 'export {}\n')
      writeFileSync(join(dir, `${name}.map`), JSON.stringify({ version: 3, sources, mappings: '' }))
      return { name }
    }
    const clean = write('clean.js', [
      '../../src/server.ts',
      '../../../../node_modules/.pnpm/@fontsource-variable+inter@5.3.0/node_modules/@fontsource-variable/inter/files/inter.woff2?url',
      '../../../share-renderer/src/protocol.ts',
    ])
    assert.deepEqual(forbiddenSources('web', [clean], dir), [])
    const dirty = write('dirty.js', [
      '../../../../node_modules/.pnpm/satori@0.18.3/node_modules/satori/dist/index.js',
      '../../../../node_modules/.pnpm/cf-workers-og@3.0.1_react@19.3.0/node_modules/cf-workers-og/src/index.ts',
      '../../../../node_modules/@resvg/resvg-wasm/index.mjs',
      '../../../share-renderer/src/core.ts',
      '../../public/fonts/share-card/NotoSansSC-Regular.otf?inline',
      '../../public/fonts/share-card/inter-latin-400-normal.woff.bin?inline',
    ])
    assert.equal(forbiddenSources('web', [clean, dirty], dir).length, 6)
    assert.deepEqual(forbiddenSources('share-renderer', [dirty], dir), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('夹具：其他模块映射正常时，单个模块缺少或损坏 source map 也报错；纯生成桥接代码放过', () => {
  const dir = mkdtempSync(join(tmpdir(), 'worker-budget-nomap-'))
  try {
    const file = (name, code, map) => {
      writeFileSync(join(dir, name), code)
      if (map !== undefined) writeFileSync(join(dir, `${name}.map`), map)
      return { name, bytes: Buffer.from(code) }
    }
    const mapped = file(
      'mapped.js',
      'export const a = 1\n',
      JSON.stringify({ version: 3, sources: ['../../src/a.ts'], mappings: '' }),
    )
    // 内嵌字体的字节不带任何旧签名：只能靠映射发现，缺映射必须报出
    const missing = file('font-chunk.js', 'var font = "T1RUTwAKAIAAAwAgQ0ZGIA"\nexport { font }\n')
    const broken = file('broken.js', 'export const b = 2\n', '{not json')
    const noSources = file('no-sources.js', 'export const c = 3\n', JSON.stringify({ version: 3 }))
    // Rolldown 生成的转发模块与 \\0 虚拟模块区块（运行时、TanStack Start 清单）没有映射也放过
    const bridge = file(
      'bridge.js',
      'import "./mapped.js";\nimport { a as b } from "./mapped.js";\nexport { b };\nexport * from "./mapped.js";\n',
    )
    const runtime = file(
      'runtime.js',
      '//#region \\0rolldown/runtime.js\nvar __defProp = Object.defineProperty;\n//#endregion\nexport { __defProp as t };\n',
    )
    // 以 \\0 之外的来源开头的区块（例如内嵌字体）不算生成代码
    const inlineRegion = file(
      'inline-region.js',
      '//#region ../Font.otf?inline\nvar f = "AAAA";\n//#endregion\nexport { f };\n',
    )
    const hits = forbiddenSources(
      'web',
      [mapped, missing, broken, noSources, bridge, runtime, inlineRegion],
      dir,
    )
    assert.deepEqual(
      hits.map((hit) => hit.slice(0, hit.indexOf('（'))),
      ['font-chunk.js', 'broken.js', 'no-sources.js', 'inline-region.js'],
    )
    assert.match(hits[0], /没有可读的 source map.*sourcemap/)
    assert.match(hits[2], /source map 缺少 sources/)
    assert.equal(isGeneratedBridge('export {}\n'), true)
    assert.equal(isGeneratedBridge('export const x = 1\n'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('夹具：Vite 把字体内嵌进 JS 时，模块名与代码都看不出来，按来源能拦住', {
  timeout: 60_000,
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'worker-budget-inline-font-'))
  try {
    writeFileSync(join(dir, 'NotoSansSC-Regular.otf'), 'FAKE-FONT-BYTES')
    writeFileSync(
      join(dir, 'index.js'),
      'import font from "./NotoSansSC-Regular.otf?inline"\nexport default { fetch() { return new Response(font) } }\n',
    )
    const require = createRequire(join(root, 'apps/web/package.json'))
    const { build } = await import(pathToFileURL(require.resolve('vite')).href)
    await build({
      root: dir,
      configFile: false,
      logLevel: 'silent',
      build: { ssr: 'index.js', outDir: 'dist', sourcemap: true, minify: true },
    })
    const out = join(dir, 'dist')
    const modules = readdirSync(out)
      .filter((name) => /\.[cm]?js$/.test(name))
      .map((name) => ({ name, bytes: readFileSync(join(out, name)) }))
    assert.ok(modules.length > 0)
    // 旧的按模块名与代码特征检查看不出内嵌字体
    assert.deepEqual(forbiddenModules('web', modules), [])
    const hits = forbiddenSources('web', modules, out)
    assert.equal(hits.length, 1, hits.join('\n'))
    assert.match(hits[0], /NotoSansSC-Regular\.otf\?inline/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('只有构建产物、没有源码与生成文件时也能测出体积与启动耗时', { timeout: 120_000 }, async () => {
  // 模拟构建缓存命中的干净工作区：wrangler 配置的 main 指向不存在的源码，只有 dist/index.js
  const dir = mkdtempSync(join(tmpdir(), 'worker-budget-artifact-'))
  writeFileSync(
    join(dir, 'wrangler.jsonc'),
    JSON.stringify({
      name: 'artifact-only',
      main: './src/index.ts',
      compatibility_date: '2026-01-01',
    }),
  )
  mkdirSync(join(dir, 'dist'))
  const code =
    'const table = Array.from({ length: 1000 }, (_, i) => i * 2)\n' +
    'export default { fetch() { return new Response(String(table.length)) } }\n'
  writeFileSync(join(dir, 'dist/index.js'), code)
  const out = join(dir, 'out')
  mkdirSync(out)
  const result = await measure(
    'artifact',
    { dir, config: null, script: 'dist/index.js', outDir: 'dist' },
    out,
    {
      runs: 2,
      bin: fileURLToPath(new URL('../apps/jobs/node_modules/.bin/wrangler', import.meta.url)),
    },
  )
  assert.equal(result.sizes.size, Buffer.byteLength(code))
  assert.equal(result.startupRuns.length, 2)
  assert.equal(result.startupMs, Math.min(...result.startupRuns))
  assert.ok(existsSync(result.profileFile))
  assert.equal(result.handlers, null)
})

test('启动耗时取活跃时间（去掉 idle），并按脚本汇总自身耗时', () => {
  const profile = {
    nodes: [
      { id: 1, callFrame: { functionName: '(root)', url: '' } },
      { id: 2, callFrame: { functionName: '(idle)', url: '' } },
      {
        id: 3,
        callFrame: { functionName: 'init', url: 'Users/me/repo/apps/web/assets/schemas-x.js' },
      },
      { id: 4, callFrame: { functionName: '', url: 'Users/me/repo/apps/web/index.js' } },
    ],
    samples: [2, 3, 3, 4],
    timeDeltas: [50_000, 30_000, 20_000, 5_000],
  }
  const summary = summarizeProfile(profile)
  assert.equal(summary.activeMs, 55)
  assert.deepEqual(summary.byScript, [
    { script: 'assets/schemas-x.js', ms: 50 },
    { script: 'index.js', ms: 5 },
  ])
})

test('源文件按包归类', () => {
  assert.equal(
    sourceGroup('node_modules/.pnpm/@scope+pkg@1.0.0_x/node_modules/@scope/pkg/dist/a.js'),
    '@scope/pkg',
  )
  // 包自带 source map 指向不存在的 node_modules/src 时仍按 pnpm 目录名归类
  assert.equal(
    sourceGroup('node_modules/.pnpm/drizzle-orm@0.45.3_abc/node_modules/src/entity.ts'),
    'drizzle-orm',
  )
  assert.equal(sourceGroup('node_modules/zod/v4/core.js'), 'zod')
  assert.equal(sourceGroup('packages/billing/src/stripe/client.ts'), 'packages/billing')
  assert.equal(sourceGroup('apps/web/src/features/ai/chat.ts'), 'apps/web/src/features/ai')
  assert.equal(sourceGroup('apps/jobs/src/index.ts'), 'apps/jobs/src')
  assert.equal(sourceGroup('https://xuanxue-west.example/lib/x.js'), 'https://xuanxue-west.example')
})

test('按 source map 把生成代码的字节归到源包', () => {
  // 第一行：0-5 列来自 sources[0]，5-12 列来自 sources[1]；第二行整行来自 sources[0]
  const code = 'aaaaabbbbbbb\ncccc'
  const map = {
    sources: ['node_modules/zod/a.js', 'packages/db/src/b.ts'],
    // AAAA = [0,0,0,0]；KCAA = [5,+1,0,0]；第二行 ADAA = [0,-1,0,0]
    mappings: 'AAAA,KCAA;ADAA',
  }
  assert.deepEqual(Object.fromEntries(bytesBySource(code, map)), { zod: 9, 'packages/db': 7 })
})

test('内容集合生成物按集合归类', () => {
  assert.equal(
    sourceGroup('apps/web/.content-collections/generated/allTarots.js'),
    'content-collections/allTarots',
  )
  assert.equal(
    sourceGroup('apps/web/src/paraglide/messages/hello.js'),
    'apps/web/src/paraglide/messages',
  )
})

test('按来源 gzip 估算：每个来源的切片拼接后单独 gzip，按 gzip 从大到小排序', () => {
  const repetitive = 'a'.repeat(4000)
  const random = Array.from({ length: 400 }, (_, i) => ((i * 7919) % 997).toString(36)).join('')
  const totals = groupTotals(
    new Map([
      ['small', ['x']],
      ['repetitive', [repetitive]],
      ['random', [random.slice(0, 600), random.slice(600)]],
    ]),
  )
  assert.deepEqual(
    totals.map(({ group }) => group),
    ['random', 'repetitive', 'small'],
  )
  const entry = totals.find(({ group }) => group === 'random')
  assert.equal(entry.size, random.length + 1) // 两段切片之间补一个换行
  assert.ok(totals.find(({ group }) => group === 'repetitive').gzipSize < 100)
})

test('构建目录里的模块按 source map 汇总到来源，含 gzip 估算', () => {
  const dir = mkdtempSync(join(tmpdir(), 'worker-budget-src-'))
  try {
    mkdirSync(join(dir, 'assets'))
    writeFileSync(join(dir, 'assets/a.js'), 'aaaaabbbbbbb\ncccc')
    writeFileSync(
      join(dir, 'assets/a.js.map'),
      JSON.stringify({
        sources: [
          '../../node_modules/zod/a.js',
          '../../.content-collections/generated/allTarots.js',
        ],
        mappings: 'AAAA,KCAA;ADAA',
      }),
    )
    const totals = sourceTotals([{ name: 'assets/a.js' }, { name: 'missing.js' }], dir)
    assert.deepEqual(totals.map(({ group, size }) => [group, size]).sort(), [
      ['content-collections/allTarots', 7],
      ['zod', 10],
    ])
    assert.ok(totals.every(({ gzipSize }) => gzipSize > 0))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('超限说明写出当前值与上限，null 只查平台限制', () => {
  const result = { sizeKiB: 1000, gzipKiB: 300.5, startupMs: 120.25 }
  assert.deepEqual(budgetFailures('web', result, { gzipKiB: 400, startupMs: 200 }), [])
  const failures = budgetFailures('web', result, { gzipKiB: 300, startupMs: 100 })
  assert.deepEqual(
    failures.map(({ kind }) => kind),
    ['size', 'startup'],
  )
  assert.match(failures[0].message, /gzip 300\.50 KiB，超出上限 300 KiB/)
  assert.match(failures[1].message, /本机启动 120\.3 ms，超出上限 100 ms/)
  assert.deepEqual(budgetFailures('web', result, null), [])
  assert.equal(
    budgetFailures('web', { ...result, sizeKiB: PLATFORM_SIZE_KIB + 1 }, null)[0].kind,
    'size',
  )
})

test('上限文件：仓库内的值有效，写错形状时报出是哪个 Worker', () => {
  const budgets = readBudgets()
  for (const name of Object.keys(WORKERS))
    assert.ok(budgets[name] === null || budgets[name].gzipKiB > 0)
  const dir = mkdtempSync(join(tmpdir(), 'worker-budget-'))
  const file = join(dir, 'budget.json')
  const empty = { web: null, jobs: null, 'share-renderer': null }
  writeFileSync(file, JSON.stringify({ ...empty, jobs: { gzipKiB: 100 } }))
  assert.throws(() => readBudgets(file), /jobs 应为 null/)
  writeFileSync(file, JSON.stringify(empty))
  assert.deepEqual(readBudgets(file), empty)
})

test('默认导出要有平台认的处理函数：只有 RPC 方法的 WorkerEntrypoint 会报出并说明怎么改', {
  timeout: 60_000,
}, async () => {
  assert.equal(handlerProblem('jobs', ['fetch', 'queue', 'scheduled']), null)
  assert.equal(handlerProblem('jobs', ['scheduled']), null)
  assert.match(handlerProblem('share-renderer', ['render']), /10068.*加上 fetch\(\)/)
  // 与 apps/share-renderer/src/index.ts 同形：去掉 fetch 时在本机 workerd 里读出只有 render
  const entry = (methods) =>
    `import { WorkerEntrypoint } from 'cloudflare:workers'\nexport default class extends WorkerEntrypoint {\n${methods}\n}\n`
  const methodsOf = async (code) =>
    defaultExportMethods(
      await parseWorkerBundle(
        await bundle([
          [
            'metadata',
            JSON.stringify({ main_module: 'index.js', compatibility_date: '2026-10-01' }),
          ],
          ['index.js', code, 'application/javascript+module'],
        ]),
      ),
      'apps/share-renderer',
    )
  const rpcOnly = await methodsOf(entry('  render() { return 1 }'))
  assert.deepEqual(rpcOnly, ['render'])
  assert.ok(handlerProblem('share-renderer', rpcOnly))
  const withFetch = await methodsOf(
    entry('  fetch() { return new Response(null, { status: 404 }) }\n  render() { return 1 }'),
  )
  assert.equal(handlerProblem('share-renderer', withFetch), null)
  // 对象形式的默认导出（web、jobs）读自身键
  assert.deepEqual(await methodsOf('export default { fetch() {}, scheduled() {} }\n'), [
    'fetch',
    'scheduled',
  ])
  // 同名但不是函数的成员不算处理函数：workerd 实际处理请求会因为没有 fetch 处理函数返回 500
  for (const value of ['true', 'null', '"fetch"', '{}']) {
    const methods = await methodsOf(`export default { fetch: ${value}, render() {} }\n`)
    assert.deepEqual(methods, ['render'], `fetch: ${value}`)
    assert.ok(handlerProblem('share-renderer', methods), `fetch: ${value} 应当报出`)
  }
  // getter 不计入；子类里同名的非函数遮住父类继承来的 fetch
  assert.deepEqual(await methodsOf('export default { get fetch() { return () => {} } }\n'), [])
  const shadowed = await methodsOf(
    `import { WorkerEntrypoint } from 'cloudflare:workers'
class Base extends WorkerEntrypoint { fetch() { return new Response(null) } }
class Child extends Base { render() { return 1 } }
Object.defineProperty(Child.prototype, 'fetch', { value: 1 })
export default Child
`,
  )
  assert.deepEqual(shadowed, ['render'])
  // 子类继承父类的 fetch 照常计入
  assert.deepEqual(
    await methodsOf(
      `import { WorkerEntrypoint } from 'cloudflare:workers'
class Base extends WorkerEntrypoint { fetch() { return new Response(null) } }
export default class extends Base { render() { return 1 } }
`,
    ),
    ['render', 'fetch'],
  )
})
