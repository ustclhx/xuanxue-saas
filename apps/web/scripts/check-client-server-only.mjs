// 客户端产物不得打包服务端依赖：按每个浏览器端脚本的 sourcemap 列出实际打包进去的模块来源，
// 来源落在数据库驱动、ORM 或 Stripe 服务端 SDK 的包里就失败。这类模块在浏览器加载时就会执行
// （如 postgres 的 Buffer.allocUnsafe），抛 Buffer is not defined，整页交互失效，还会把服务端实现暴露给浏览器。
// 常见原因：*.functions.ts 等会进客户端的文件，模块顶层引用了服务端模块（处理函数以外的函数、typeof 服务端函数）。
// 只按 sourcemap 判断（代码里的普通文字不算）；扫描客户端产物目录下全部 .js / .mjs（含子目录，不受营销预渲染开关影响）；
// 缺少、无法解析或来源列表为空（含 null、空字符串）的 sourcemap，除纯 import/export 转发外一律报出，避免因缺映射漏判。
// 用法：node scripts/check-client-server-only.mjs [客户端产物目录]；Cloudflare 构建（dist/client）与
// 自托管构建（.output/public，在清理公开 sourcemap 之前）都会执行。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from '../../../scripts/lib/is-main.mjs'

/** 只能在服务端运行的依赖包名 */
export const SERVER_ONLY_PACKAGES = [
  'postgres',
  'pg',
  'pg-protocol',
  'pg-pool',
  'pg-connection-string',
  'drizzle-orm',
  'stripe',
  '@neondatabase/serverless',
]

const PACKAGE_IN_PATH = /node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?((?:@[^/]+\/)?[^/]+)\//g

/** sourcemap 中一条来源路径所属的全部包名（pnpm 路径里外层是虚拟仓库，取其中的真实包） */
export function sourcePackages(source) {
  return [...String(source).matchAll(PACKAGE_IN_PATH)].map((match) => match[1])
}

// 纯转发语句：import "x"、import {a} / * as a / a from "x"、export {a}、export {a} / * from "x"。
// export const / function / class / default 带实际代码，不算转发。
const FORWARD_STATEMENT =
  /^(?:import\s*(?:(?:[\w$]+\s*,?\s*)?(?:\{[^}]*\}|\*\s*as\s+[\w$]+)?\s*from\s*)?["'][^"']+["']|export\s*(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})(?:\s*from\s*["'][^"']+["'])?)$/

/** 去掉注释后只剩 import/export 转发语句（构建产出的分包转发文件没有 sourcemap） */
export function isForwardOnly(code) {
  const statements = code
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
  return statements.every((part) => FORWARD_STATEMENT.test(part))
}

/**
 * 读出可用来核对来源的 sourcemap：sources 必须是非空数组，且每一项都是非空字符串。
 * 空列表、null 或空字符串的来源对应不到文件，无法核对打包了什么，按「没有映射」处理。
 */
function readMap(path) {
  try {
    const map = JSON.parse(readFileSync(path, 'utf8'))
    const sources = map?.sources
    if (!Array.isArray(sources) || sources.length === 0) return null
    if (!sources.every((source) => typeof source === 'string' && source.trim() !== '')) return null
    return map
  } catch {
    return null
  }
}

// 项目改动：本项目的客户端构建会单独产出打包器自身的运行时分包（rolldown-runtime-*.js，约 1 KB 的模块包装函数），
// 它没有任何模块来源，因而没有 sourcemap。只放行这一种：文件名固定、体积很小、不引入任何模块。
const BUNDLER_RUNTIME = /^rolldown-runtime-[\w-]+\.js$/
const BUNDLER_RUNTIME_MAX_BYTES = 4096
export function isBundlerRuntime(name, code) {
  return (
    BUNDLER_RUNTIME.test(name) &&
    code.length <= BUNDLER_RUNTIME_MAX_BYTES &&
    !/\bimport\s*[({"'`*\w]|\bfrom\s*["'`]/.test(code)
  )
}

// 项目改动：`?raw` 导入的文本（流年页按需加载的年度详批示例报告 annual-samples/*.md）单独成块，
// 产物只有一个字符串常量的默认导出，打包器给出的 sourcemap 来源为空。这种块不引入、不执行任何模块，
// 只放行「一个不含插值的字符串常量 + 默认导出」这一种写法。
const STRING_CONSTANT =
  /^var\s+([\w$]+)\s*=\s*(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\$]|\\[\s\S]|\$(?!\{))*`)\s*;?\s*export\s*\{\s*\1\s+as\s+default\s*\}\s*;?\s*$/
export function isStringConstant(code) {
  return STRING_CONSTANT.test(code.trim())
}

/** 返回 clientDir 下打包了服务端依赖，或缺少 / 无法解析 sourcemap 而无法判断的脚本 */
export function findServerOnlyModules(clientDir) {
  const violations = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(path)
        continue
      }
      if (!/\.m?js$/.test(entry.name)) continue
      const file = relative(clientDir, path)
      const forwardOnly = () => isForwardOnly(readFileSync(path, 'utf8'))
      if (!existsSync(`${path}.map`)) {
        if (!forwardOnly() && !isBundlerRuntime(entry.name, readFileSync(path, 'utf8')))
          violations.push({ file, reason: 'missing-sourcemap' })
        continue
      }
      const map = readMap(`${path}.map`)
      if (!map) {
        if (!forwardOnly() && !isStringConstant(readFileSync(path, 'utf8')))
          violations.push({ file, reason: 'invalid-sourcemap' })
        continue
      }
      const found = new Set()
      for (const source of map.sources)
        for (const name of sourcePackages(source))
          if (SERVER_ONLY_PACKAGES.includes(name) && !found.has(name)) {
            found.add(name)
            violations.push({ file, reason: 'server-only-package', package: name, source })
          }
    }
  }
  if (existsSync(clientDir)) walk(clientDir)
  return violations
}

if (isMain(import.meta.url)) {
  const clientDir = resolve(
    process.argv[2] ?? fileURLToPath(new URL('../dist/client', import.meta.url)),
  )
  if (!existsSync(clientDir)) {
    console.error(`客户端包检查失败：找不到客户端产物目录 ${clientDir}`)
    process.exit(1)
  }
  const violations = findServerOnlyModules(clientDir)
  if (violations.length > 0) {
    console.error(
      '客户端包检查失败：浏览器端脚本打包了只能在服务端运行的依赖，或缺少可核对来源的 sourcemap，页面加载时可能报错（如 Buffer is not defined）。' +
        '检查 *.functions.ts 等会进客户端的文件：模块顶层不要引用服务端模块（处理函数以外的函数、typeof 服务端函数），' +
        '这类代码移进处理函数或 *.server.ts，类型从包里做 import type。',
    )
    for (const v of violations)
      console.error(
        v.reason === 'missing-sourcemap'
          ? `  - ${v.file}：缺少 sourcemap，无法核对打包来源`
          : v.reason === 'invalid-sourcemap'
            ? `  - ${v.file}：sourcemap 无法解析或来源列表为空，无法核对打包来源`
            : `  - ${v.file}：含 ${v.package}（${v.source}）`,
      )
    process.exitCode = 1
  } else {
    console.log('客户端包检查通过：浏览器端脚本未打包服务端依赖')
  }
}
