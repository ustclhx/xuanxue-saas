#!/usr/bin/env node
// pvuv 广告位标记检查：2026-12-20 版 f.js（证据库 pvuv-fjs/2026-12-20-47d09fc45908.pretty.js）在页面上
// 找到 `[data-<命名空间>-slot]` 或 `[data-pvuv-slot]` 时，会从 f.js 所在主机加载未经复核的 fs.js（第 1244–1272 行，
// 选择器在第 1249 行）。命名空间按 f.js 的读取规则：第 37 行从 f.js 的 script 元素读 `data-ns`
// （须匹配 /^[a-z][a-z0-9]{1,15}$/），第 47 行 F = "data-" + (ns || "pvuv") + "-"，第 48 行 Q = "data-pvuv-"。
// 本站加载器（pvuv-loader.ts）不设 data-ns，所以禁止的是 data-pvuv-slot；以后加载器写死了 data-ns，
// 同时禁止 data-<该值>-slot；data-ns 不是字面量时无法判断，直接报错。
// 扫描可渲染的源码与内容；测试、e2e、夹具与本检查自身不扫。
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isMain } from './lib/is-main.mjs'

export const LOADER = 'apps/web/src/features/analytics/pvuv-loader.ts'
const REASON = 'pvuv 的 f.js 见到这个标记会从 www.pvuv.ai 加载未经复核的 fs.js（广告位脚本）'
const HOW =
  '改用项目自有、不是 data-<pvuv 命名空间>-slot 形式的属性名，或去掉该标记；确需 pvuv 广告位时先按 docs/runbooks/pvuv-fjs.md 复核 fs.js'

/** 扫描范围：web 源码与内容、插件、共享 UI、public 下的 html */
export function isScanned(path) {
  if (!/^(apps\/web\/src|apps\/web\/content|apps\/web\/public|plugins|packages\/ui)\//.test(path))
    return false
  if (path.startsWith('apps/web/public/') && !/\.html?$/.test(path)) return false
  if (!/\.(?:[cm]?[jt]sx?|mdx?|html?|json|ya?ml)$/.test(path)) return false
  return (
    !/\.(test|spec|d)\.[cm]?[jt]sx?$/.test(path) &&
    !/(^|\/)(__tests__|fixtures|__fixtures__|e2e|test)\//.test(path)
  )
}

/** pvuv-loader.ts 设置的 data-ns；返回 { namespaces, problems } */
export function loaderNamespaces(loaderText) {
  const namespaces = ['pvuv']
  const problems = []
  for (const match of loaderText.matchAll(/['"`]data-ns['"`]\s*,\s*([^)]*)\)/g)) {
    const literal = /^\s*['"]([a-z][a-z0-9]{1,15})['"]\s*$/.exec(match[1])
    if (literal) namespaces.push(literal[1])
    else
      problems.push(
        `${LOADER}: data-ns 不是字面量，无法确定 pvuv 广告位标记的命名空间；写成字面量以便本检查覆盖 data-<ns>-slot`,
      )
  }
  return { namespaces: [...new Set(namespaces)], problems }
}

/** 返回违规说明；files 为 [{ path, text }] */
export function pvuvSlotProblems(files, namespaces = ['pvuv']) {
  const problems = []
  for (const { path, text } of files)
    for (const ns of namespaces) {
      // HTML 属性名不分大小写；dataset 写法是驼峰 <ns>Slot
      const patterns = [
        new RegExp(`data-${ns}-slot`, 'i'),
        new RegExp(`dataset(?:\\.|\\[\\s*['"\`])${ns}Slot\\b`),
      ]
      if (patterns.some((pattern) => pattern.test(text)))
        problems.push(`${path}: 出现 data-${ns}-slot。${REASON}。改法：${HOW}`)
    }
  return problems
}

if (isMain(import.meta.url)) {
  const paths = execFileSync('git', ['ls-files', 'apps/web', 'plugins', 'packages/ui'], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter(isScanned)
  const { namespaces, problems: nsProblems } = loaderNamespaces(readFileSync(LOADER, 'utf8'))
  const problems = [
    ...nsProblems,
    ...pvuvSlotProblems(
      paths.map((path) => ({ path, text: readFileSync(path, 'utf8') })),
      namespaces,
    ),
  ]
  if (problems.length > 0) {
    console.error(`pvuv 广告位标记检查失败：\n${problems.join('\n')}`)
    process.exit(1)
  }
  console.log(
    `pvuv 广告位标记检查通过（${paths.length} 个文件，命名空间 ${namespaces.join(', ')}）`,
  )
}
