import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseJsonc } from '../../../scripts/production/check-wrangler-envs.mjs'
import { addDevModuleRouting, DEV_MODULE_DIRS, DEV_WORKER_FIRST } from './dev-module-routing.ts'

/**
 * 本地 dev 下，客户端模块按「相对 apps/web 的根路径」请求（如 `/content/tojeong/ko/gwae/1.json?import`）。
 * wrangler.jsonc 的 `run_worker_first` 把未排除的路径交给 Worker，Worker 返回 404 页，
 * 页面只在 dev 里加载失败（Nightly #448：토정비결分享结果、黄历内容集合）。
 * 这里找出 src 引用到的 apps/web 下 src 以外的顶层目录，要求开发服务器配置里都有 `!/<目录>/*` 排除规则，
 * 而发布配置不含（线上这些前缀要经应用返回 404 与安全头）。
 */
const webRoot = fileURLToPath(new URL('../', import.meta.url))
const srcRoot = join(webRoot, 'src')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === 'paraglide' ? [] : sourceFiles(path)
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

/** 相对路径的 import、动态 import 与 import.meta.glob 模式（`import type` 不产生请求，不算） */
const SPECIFIER =
  /(?:^import\s+(?!type\s)[^;]*?from\s+|import\s*\(\s*|import\.meta\.glob(?:<[^>]*>)?\(\s*)['"`](\.{1,2}\/[^'"`]+)['"`]/gm

/** src/server 里 dev 的客户端模块图经 *.functions.ts 仍会请求到的文件：它的引用也要能在 dev 里加载 */
const CONTENT_STORE = join('src', 'server', 'content-store.ts')

/** 只在 Worker 里运行、不进客户端模块图的文件 */
const serverOnly = (file: string) =>
  (file.startsWith(`src${sep}server${sep}`) && file !== CONTENT_STORE) ||
  /\.server\.tsx?$/.test(file) ||
  // 邮件文案（messages/*/readings-email.json）只由 growth/service.ts、reading-delivery.ts 在服务端引用
  file === join('src', 'features', 'readings', 'optin-email.ts')

function referencedTopDirs(): Map<string, string> {
  const dirs = new Map<string, string>()
  for (const file of sourceFiles(srcRoot)) {
    const text = readFileSync(file, 'utf8')
    // @content-collections/vite 把 `content-collections` 别名到 apps/web/.content-collections/generated。
    if (/from\s+['"]content-collections['"]/.test(text) && !dirs.has('.content-collections'))
      dirs.set('.content-collections', relative(webRoot, file))
    if (serverOnly(relative(webRoot, file))) continue
    for (const [, specifier] of text.matchAll(SPECIFIER)) {
      const target = resolve(dirname(file), specifier as string)
      const rel = relative(webRoot, target)
      if (rel.startsWith('..') || rel.startsWith(`src${sep}`)) continue
      const top = rel.split(sep)[0] as string
      if (!dirs.has(top)) dirs.set(top, relative(webRoot, file))
    }
  }
  return dirs
}

type Wrangler = {
  assets: { run_worker_first: string[] }
  env?: Record<string, { assets?: { run_worker_first?: string[] } }>
}
const published = () =>
  parseJsonc(readFileSync(join(webRoot, 'wrangler.jsonc'), 'utf8')) as Wrangler
const DEV_RULES: string[] = [...DEV_WORKER_FIRST, ...DEV_MODULE_DIRS.map((dir) => `!/${dir}/*`)]

describe('本地 dev 的模块请求不被 Worker 拦下', () => {
  it('src 引用的 apps/web 顶层目录都在开发服务器的 run_worker_first 里排除', () => {
    const dev = published()
    addDevModuleRouting(dev, { command: 'serve', isPreview: false })
    const rules = new Set(dev.assets.run_worker_first)
    // `/*` 之外再写先到 Worker 的路径，开发服务器会报「redundant」并拒绝启动
    expect([...rules].filter((rule) => !rule.startsWith('!'))).toEqual(['/*'])
    const dirs = referencedTopDirs()
    // 守卫本身要能找到已知的三处引用，否则说明扫描失效
    expect([...dirs.keys()]).toEqual(
      expect.arrayContaining(['content', '.content-collections', 'scripts']),
    )
    const missing = [...dirs]
      .filter(([dir]) => !rules.has(`!/${dir}/*`))
      .map(([dir, file]) => `${dir}（${file} 引用）`)
    expect(
      missing,
      '把目录加进 apps/web/scripts/dev-module-routing.ts 的 DEV_MODULE_DIRS（只在开发服务器生效），否则本地 dev 客户端加载这些模块会得到 Worker 的 404 页',
    ).toEqual([])
  })

  it('发布配置（各环境）与构建、预览不含这些排除规则：线上这些前缀仍由应用返回 404 与安全头', () => {
    const config = published()
    const lists = [
      config.assets.run_worker_first,
      ...Object.values(config.env ?? {}).flatMap((env) => env.assets?.run_worker_first ?? []),
    ].flat()
    expect(
      lists.filter((rule) => DEV_RULES.includes(rule)),
      '不要把开发服务器专用的排除写进 wrangler.jsonc，放在 scripts/dev-module-routing.ts',
    ).toEqual([])
    for (const env of [
      { command: 'build', isPreview: false },
      { command: 'serve', isPreview: true },
    ] as const) {
      const copy = published()
      addDevModuleRouting(copy, env)
      expect(copy.assets.run_worker_first, JSON.stringify(env)).toEqual(
        published().assets.run_worker_first,
      )
    }
  })

  it('vite.config.ts 在 Cloudflare 插件的配置回调里调用 addDevModuleRouting', () => {
    const vite = readFileSync(join(webRoot, 'vite.config.ts'), 'utf8')
    expect(vite).toMatch(/addDevModuleRouting\(config, \{ command, isPreview \}\)/)
  })
})
