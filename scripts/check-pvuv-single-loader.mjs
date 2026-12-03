#!/usr/bin/env node
// pvuv 只能有一个加载器（replace-pvuv-with-template D4）：发布门禁 check-site-isolation 只看服务端 head，
// 数不到客户端插入的 f.js，所以在源码层面挡住第二个加载器。规则：
// 1. 运行时源码里名为 pvuv* 的文件只能在 apps/web/src/features/analytics/ 下；
// 2. pvuv 脚本地址（www.pvuv.ai、pvuv.ai/f.js）的字符串字面量只能写在 packages/config/src/analytics.ts；
// 3. 脚本地址常量 PVUV_SCRIPT_URL / PVUV_SCRIPT_ORIGIN 只能由 analytics/pvuv.ts 与 security-headers.ts 引用（及 config 包入口再导出）；
// 4. 'xuanxue-pvuv' 开头的元素 id 只能在 analytics/pvuv.ts 定义；
// 5. 加载分包 pvuv-loader.ts 只能由 analytics/pvuv.ts 导入。
// 测试、e2e 与检查脚本不在扫描范围内。
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isMain } from './lib/is-main.mjs'

const ANALYTICS = 'apps/web/src/features/analytics/'
const PVUV_MODULE = `${ANALYTICS}pvuv.ts`
const CONFIG = 'packages/config/src/analytics.ts'
const HOW =
  'pvuv 只能经 apps/web/src/features/analytics/pvuv.ts 加载（startPvuv / loadPvuv），不要另写加载器'

export function isRuntimeSource(path) {
  return (
    /^((apps|packages)\/[^/]+\/src|plugins\/[^/]+)\//.test(path) &&
    /\.[cm]?[jt]sx?$/.test(path) &&
    !/\.(test|spec|d)\.[cm]?[jt]sx?$/.test(path) &&
    !/(^|\/)(__tests__|fixtures|__fixtures__|generated|paraglide)\//.test(path)
  )
}

// 定义、包入口再导出、加载模块与 CSP
const CONSTANT_USERS = new Set([
  CONFIG,
  'packages/config/src/index.ts',
  PVUV_MODULE,
  'apps/web/src/security-headers.ts',
])

const SCRIPT_LITERAL = /['"`][^'"`\n]*(?:\/\/www\.pvuv\.ai|pvuv\.ai\/f\.js)/
const SCRIPT_CONSTANT = /\bPVUV_SCRIPT_(?:URL|ORIGIN)\b/
const ELEMENT_ID = /['"`]xuanxue-pvuv/
const LOADER_IMPORT = /\bpvuv-loader(?:\.ts)?['"`]/

/** 返回违规说明；files 为 [{ path, text }] */
export function pvuvLoaderProblems(files) {
  const problems = []
  for (const { path, text } of files) {
    const name = path.split('/').at(-1) ?? ''
    if (/^pvuv/i.test(name) && !path.startsWith(ANALYTICS))
      problems.push(`${path}: pvuv 文件只能放在 ${ANALYTICS}（${HOW}）`)
    if (path !== CONFIG && SCRIPT_LITERAL.test(text))
      problems.push(`${path}: 写了 pvuv 脚本地址，改用 ${CONFIG} 的常量（${HOW}）`)
    if (!CONSTANT_USERS.has(path) && SCRIPT_CONSTANT.test(text))
      problems.push(`${path}: 引用了 pvuv 脚本地址常量（${HOW}）`)
    if (path !== PVUV_MODULE && ELEMENT_ID.test(text))
      problems.push(
        `${path}: 定义了 xuanxue-pvuv* 元素 id，改用 ${PVUV_MODULE} 导出的常量（${HOW}）`,
      )
    if (path !== PVUV_MODULE && path !== `${ANALYTICS}pvuv-loader.ts` && LOADER_IMPORT.test(text))
      problems.push(`${path}: 导入了 pvuv 加载分包（${HOW}）`)
  }
  return problems
}

if (isMain(import.meta.url)) {
  const paths = execFileSync('git', ['ls-files', 'apps', 'packages', 'plugins'], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter(isRuntimeSource)
  const problems = pvuvLoaderProblems(
    paths.map((path) => ({ path, text: readFileSync(path, 'utf8') })),
  )
  if (problems.length > 0) {
    console.error(`pvuv 单加载器检查失败：\n${problems.join('\n')}`)
    process.exit(1)
  }
  console.log(`pvuv 单加载器检查通过（${paths.length} 个运行时源码文件）`)
}
