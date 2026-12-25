// 构建产物的静态响应头与 /assets/ 目录检查（模板 0.21.1 #739）：
// 1. 整个构建目录里只能有一份 `_headers`，位于客户端产物根（dist/client/_headers）。Workers 只读这一份，
//    第二份（如构建插件另行生成）会让规则静默丢失或互相覆盖。规则统一写在 apps/web/public/_headers。
// 2. 这份文件必须同时含 `/assets/*` 一年 immutable 与项目自有的分享图、分享卡片字体、出生地切片规则。
// 3. `/assets/` 下一年不重新验证，只许放文件名带内容指纹的构建资源；固定文件名的文件放其他目录。
//    来源先看静态目录：public/assets/ 下的文件会被原样复制进去，不论文件名像不像指纹都报出
//    （如 notice-20261213.txt 恰好符合指纹格式）；其余文件再按 Vite 的指纹文件名判断。
// 静态文件与 Worker 的分工（含缺失文件不带长期缓存）由 check-static-routing.ts 核对。
// 用法：node scripts/check-headers-output.mjs [构建目录，默认 dist] [静态目录，默认 public]
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { contentTypeOf, MAX_RELEASE_ASSET_BYTES } from '../../../scripts/deploy/release-assets.mjs'
import { isMain } from '../../../scripts/lib/is-main.mjs'

const IMMUTABLE = 'public, max-age=31536000, immutable'

/** 构建产物里必须出现的缓存规则（路径 → Cache-Control） */
export const REQUIRED_RULES = {
  '/assets/*': IMMUTABLE,
  '/og/*': 'public, max-age=86400',
  '/fonts/share-card/*': IMMUTABLE,
  '/geo/*': IMMUTABLE,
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
      else if (!name.endsWith('.map') && !contentTypeOf(name))
        problems.push(
          `client/${relative(join(root, 'client'), path)} 的类型没有登记，发版时存不进备用桶、发布会停下；` +
            '在 scripts/deploy/release-assets.mjs 的 CONTENT_TYPES 补上。',
        )
      else if (!name.endsWith('.map') && statSync(path).size > MAX_RELEASE_ASSET_BYTES)
        problems.push(
          `client/${relative(join(root, 'client'), path)} 超过 ${MAX_RELEASE_ASSET_BYTES} 字节，发版时存不进备用桶、发布会停下；拆小它。`,
        )
    })
  return problems
}

if (isMain(import.meta.url)) {
  const dist = resolve(process.argv[2] ?? fileURLToPath(new URL('../dist', import.meta.url)))
  const publicDir = resolve(process.argv[3] ?? fileURLToPath(new URL('../public', import.meta.url)))
  const problems = findHeadersProblems(dist, publicDir)
  if (problems.length) {
    for (const problem of problems) console.error(`✗ ${problem}`)
    process.exit(1)
  }
  console.log('✓ 构建产物只有一份 _headers，规则齐全，/assets/ 下均为带指纹的文件')
}
