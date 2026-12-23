// 构建产物的静态响应头与 /assets/ 目录检查（模板 0.21.1 #739）：
// 1. 整个构建目录里只能有一份 `_headers`，位于客户端产物根（dist/client/_headers）。Workers 只读这一份，
//    第二份（如构建插件另行生成）会让规则静默丢失或互相覆盖。规则统一写在 apps/web/public/_headers。
// 2. 这份文件必须同时含 `/assets/*` 一年 immutable 与项目自有的分享图、分享卡片字体、出生地切片规则。
// 3. `/assets/` 下一年不重新验证，只许放文件名带内容指纹的构建资源；固定文件名的文件放其他目录。
//    来源先看静态目录：public/assets/ 下的文件会被原样复制进去，不论文件名像不像指纹都报出
//    （如 notice-20261213.txt 恰好符合指纹格式）；其余文件再按 Vite 的指纹文件名判断。
// 4. 不存在的静态文件不能带长期缓存：`_headers` 只按路径生效、不分状态码，所以有缓存规则的路径在 wrangler.jsonc 的
//    run_worker_first 里既不能排除（`!`）也不能整站先到 Worker，文件不存在时才会交给 Worker 返回 no-store（2026-12-24）。
//    反过来，构建产物里不在直出目录（DIRECT_FILES）的文件都要先到 Worker，免得绕过站点守卫。
// 用法：node scripts/check-headers-output.mjs [构建目录，默认 dist] [静态目录，默认 public]
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from '../../../scripts/lib/is-main.mjs'
import { parseJsonc } from '../../../scripts/production/check-wrangler-envs.mjs'

const IMMUTABLE = 'public, max-age=31536000, immutable'

/** 构建产物里必须出现的缓存规则（路径 → Cache-Control） */
export const REQUIRED_RULES = {
  '/assets/*': IMMUTABLE,
  '/og/*': 'public, max-age=86400',
  '/fonts/share-card/*': IMMUTABLE,
  '/geo/*': IMMUTABLE,
}

/** 可以不经 Worker 直接返回的文件；缺失时由 src/server/cloudflare/assets.ts 的 staticDirectoryResponse 返回 404（那里的目录要一致） */
export const DIRECT_FILES = [
  '/assets/*',
  '/fonts/*',
  '/geo/*',
  '/images/*',
  '/og/*',
  '/tarot/*.webp',
]
/** 不公开或内容无所谓的文件 */
const IGNORED_FILES = ['/_headers', '/.assetsignore', '/tarot/SOURCES.md']

/** 与 Workers 静态路由相同的匹配：`*` 匹配任意字符，其余逐字比较整个路径 */
export const matchesRule = (rule, path) =>
  new RegExp(
    `^${rule
      .split('*')
      .map((part) => part.replace(/[\\^$+?.()|[\]{}]/g, '\\$&'))
      .join('.*')}$`,
  ).test(path)

/** run_worker_first 与缓存规则、构建产物是否相容；files 为构建产物的地址（已编码） */
export function findRoutingProblems(rules, files = []) {
  if (!Array.isArray(rules)) return ['wrangler.jsonc 的 assets.run_worker_first 应为路径列表。']
  const problems = []
  const first = rules.filter((rule) => !rule.startsWith('!'))
  const excluded = rules.filter((rule) => rule.startsWith('!')).map((rule) => rule.slice(1))
  for (const path of Object.keys(REQUIRED_RULES)) {
    const missing = path.replace('*', 'missing-00000000.js')
    const hit = [...excluded.filter((rule) => matchesRule(rule, missing)).map((rule) => `!${rule}`)]
    if (hit.length)
      problems.push(
        `run_worker_first 里的 ${hit.join('、')} 会让 ${path} 下不存在的文件由静态层返回 404，并带上 _headers 的长期缓存，` +
          '浏览器会一直记住；删掉这条，存在的文件本来就由静态层直接返回。',
      )
    if (first.some((rule) => matchesRule(rule, missing)))
      problems.push(
        `run_worker_first 里有规则让 ${path} 全部先到 Worker，每个静态文件都会计费并变慢；只列必须先到 Worker 的路径，不要写 "/*"。`,
      )
  }
  // 按实际生效结果判断：`!` 规则优先于正向规则，两边都匹配的文件仍由静态层直接返回
  const matches = (list, file) => list.some((rule) => matchesRule(rule, file))
  const exposed = files.filter(
    (file) =>
      !matches([...DIRECT_FILES, ...IGNORED_FILES], file) &&
      (matches(excluded, file) || !matches(first, file)),
  )
  if (exposed.length)
    problems.push(
      `构建产物里有 ${exposed.length} 个文件会不经 Worker 直接公开（如 ${exposed.slice(0, 3).join('、')}）：` +
        '要过站点守卫的，把路径加进 wrangler.jsonc 的 run_worker_first，并删掉盖住它的 `!` 规则；可以直出的，加进本文件的 DIRECT_FILES 与 staticDirectoryResponse。',
    )
  return problems
}

/** Vite / Rollup 的默认文件名 `[name]-[hash].[ext]`，指纹为 8 位 base64url */
const FINGERPRINTED = /-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+(?:\.map)?$/

function walk(dir, visit) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, visit)
    else visit(path, entry.name)
  }
}

/** 解析 `_headers`：路径行顶格，响应头缩进 */
export function parseCacheRules(text) {
  const rules = {}
  let path = ''
  for (const line of text.split('\n')) {
    if (/^[^\s#]/.test(line)) path = line.trim()
    const cache = line.match(/^\s+Cache-Control:\s*(.*)/i)
    if (cache && path) rules[path] = cache[1].trim()
  }
  return rules
}

export function findHeadersProblems(distDir, publicDir) {
  const root = resolve(distDir)
  const problems = []
  if (publicDir && existsSync(join(publicDir, 'assets')))
    walk(join(publicDir, 'assets'), (path) => {
      problems.push(
        `public/${relative(resolve(publicDir), path)} 会原样复制到一年不重新验证的 /assets/ 下，内容改了文件名也不变；` +
          '放到其他目录（如 public/fonts、public/images）。',
      )
    })
  if (!existsSync(root)) return [...problems, `构建目录 ${root} 不存在，先运行 vite build。`]
  const headers = []
  walk(root, (path, name) => {
    if (name === '_headers') headers.push(relative(root, path))
  })
  if (headers.length !== 1 || headers[0] !== join('client', '_headers'))
    problems.push(
      `构建产物里应恰好有一份 client/_headers，实际为：${headers.join('、') || '无'}。` +
        '规则只写在 apps/web/public/_headers，构建插件不要再输出 _headers。',
    )
  const client = join(root, 'client', '_headers')
  if (existsSync(client)) {
    const rules = parseCacheRules(readFileSync(client, 'utf8'))
    for (const [path, value] of Object.entries(REQUIRED_RULES))
      if (rules[path] !== value)
        problems.push(
          `client/_headers 缺少 ${path} 的缓存规则「${value}」（实际：${rules[path] ?? '无'}），在 apps/web/public/_headers 补上。`,
        )
  }
  const assets = join(root, 'client', 'assets')
  if (existsSync(assets))
    walk(assets, (path, name) => {
      if (!FINGERPRINTED.test(name))
        problems.push(
          `client/${relative(join(root, 'client'), path)} 文件名不带内容指纹，却放在一年不重新验证的 /assets/ 下；` +
            '固定文件名的资源放到其他目录（如 public/fonts、public/images）。',
        )
    })
  return problems
}

if (isMain(import.meta.url)) {
  const dist = resolve(process.argv[2] ?? fileURLToPath(new URL('../dist', import.meta.url)))
  const publicDir = resolve(process.argv[3] ?? fileURLToPath(new URL('../public', import.meta.url)))
  const { assets } = parseJsonc(
    readFileSync(fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)), 'utf8'),
  )
  const files = []
  const client = join(dist, 'client')
  if (existsSync(client))
    walk(client, (path) =>
      files.push(encodeURI(`/${relative(client, path).replaceAll('\\', '/')}`)),
    )
  const problems = [
    ...findHeadersProblems(dist, publicDir),
    ...findRoutingProblems(assets.run_worker_first, files),
  ]
  if (problems.length) {
    for (const problem of problems) console.error(`✗ ${problem}`)
    process.exit(1)
  }
  console.log(
    '✓ 构建产物只有一份 _headers，规则齐全，/assets/ 下均为带指纹的文件，缺失的文件不带长期缓存',
  )
}
