#!/usr/bin/env node
// 本地 Playwright 配置不许收进远程用例（replace-pvuv-with-template D5）：e2e/production/ 与 e2e/staging/ 下的用例
// 面向线上站点，只能由默认配置在设置 PRODUCTION_URL / STAGING_URL 时运行。其他配置改写 testMatch / testIgnore 时
// 容易把它们一并匹配进来（曾让本机与夜间的 pvuv 套件对着线上西方站跑），所以对每个 apps/web/playwright*.config.ts
// 在不设远程地址时执行 `playwright test --list`，列出的用例不得位于这两个目录。
// 同一份清单另查：e2e/ 下每个用例文件至少有一个配置在跑（默认配置排除、又没归进别的配置的文件会悄悄漏跑）；
// 冒烟两份不含同一个文件；必须合并前跑、别的配置也在跑的文件（SMOKE_REQUIRED）没有从冒烟里漏掉；继承冒烟配置的配置没有把它的两个项目一起带过去。
// 再分别带上 STAGING_URL、PRODUCTION_URL（本机无效端口，只列清单不发请求）各加载一遍：本地配置必须在加载时就拒绝，
// 否则本地签发的会话、夹具和付款流程会发往线上；本来就面向预发或生产的登记在 REMOTE_CONFIGS，只许列出自己的线上用例。
// 已有的例外记为欠账，只许减少：欠账不再出现时也报错，提示删掉该条。
import { execFile } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { isMain } from './lib/is-main.mjs'

const WEB = join(import.meta.dirname, '..', 'apps', 'web')
const E2E = join(WEB, 'e2e')
const REMOTE = /^(?:production|staging)\//

/** 合并前冒烟的配置与它的项目名（两份并行，docs/ci.md §3） */
const SMOKE_CONFIG = 'playwright.smoke.config.ts'
const SMOKE_PROJECT = /^smoke-\d+$/

/** 欠账：配置文件 → 允许暂时列出的远程用例文件 */
export const DEBT = {
  // 冒烟配置的 testMatch 'smoke.spec.ts' 同时匹配到生产只读冒烟；它只用相对地址访问本地服务器，不碰线上
  [SMOKE_CONFIG]: ['production/smoke.spec.ts'],
}

/** 线上地址的环境变量 */
export const REMOTE_VARS = ['STAGING_URL', 'PRODUCTION_URL']

/** 可以对着线上地址运行的配置 → 允许的环境变量，与此时能列出的用例文件（相对 e2e/）。新增本地配置不登记，在配置里拒绝 */
export const REMOTE_CONFIGS = {
  'playwright.config.ts': { STAGING_URL: /^staging\//, PRODUCTION_URL: /^production\// },
  // 真实 Stripe 测试模式的验收，本地或预发（docs/runbooks/p2-payment-integration.md）
  'playwright.stripe.config.ts': { STAGING_URL: /^\.\.\/e2e-live\// },
}

/** 本地配置拒绝线上地址时的报错写法；别的加载失败（语法错误、没有用例）不算拒绝 */
const REFUSED = /only supports? the (?:isolated )?local/

/**
 * 必须在合并前跑的用例文件。又被别的配置（夜间全量等）覆盖的一定要登记：从冒烟分组里漏掉时别的配置仍会跑到它，
 * 「没有任何配置在跑」查不出来。只在冒烟里跑的文件漏掉时已有那条检查，可以不登记。
 */
export const SMOKE_REQUIRED = [
  'hydration.spec.ts',
  'hydration-clock.spec.ts',
  'hydration-query.spec.ts',
  'i18n-preference.spec.ts',
  'reading-optin.spec.ts',
  'split-site-accounts.spec.ts',
  'stats-outlet.spec.ts',
]

const HOW =
  '收紧该配置的 testMatch（如 /\\/e2e\\/<名字>\\.spec\\.ts$/）或在 testIgnore 中保留 **/production/** 与 **/staging/**'

/**
 * `--list --reporter=json` 的输出 → [{ file, project }]。file 是用例文件（相对 e2e/），
 * 不是用例定义所在的文件：用例可以定义在共用的 .ts 里。
 */
export function listedFiles(json, e2e = E2E) {
  const { config, suites } = JSON.parse(json)
  const projects = (suite) => [
    ...(suite.specs ?? []).flatMap((spec) => spec.tests.map((t) => t.projectName)),
    ...(suite.suites ?? []).flatMap(projects),
  ]
  return suites.flatMap((suite) =>
    [...new Set(projects(suite))].map((project) => ({
      file: relative(e2e, resolve(config.rootDir, suite.file)),
      project,
    })),
  )
}

/** listed：配置文件 → listedFiles 的结果；返回违规说明 */
export function remoteListProblems(listed, debt = DEBT) {
  const problems = []
  for (const [config, entries] of Object.entries(listed)) {
    if (config !== SMOKE_CONFIG && entries.some(({ project }) => SMOKE_PROJECT.test(project)))
      problems.push(
        `${config}: 继承了冒烟配置的项目，实际跑的是冒烟用例而不是自己的 testMatch；写 projects: base.projects（base 来自 playwright.config.ts）`,
      )
    const files = new Set(entries.map(({ file }) => file).filter((file) => REMOTE.test(file)))
    const allowed = new Set(debt[config] ?? [])
    for (const file of files)
      if (!allowed.has(file))
        problems.push(`${config}: 列出了远程用例 e2e/${file}，本地运行会访问线上站点（${HOW}）`)
    for (const file of allowed)
      if (!files.has(file))
        problems.push(
          `${config}: 欠账 e2e/${file} 已不再列出，从 scripts/check-playwright-local.mjs 的 DEBT 中删掉这一条`,
        )
  }
  return problems
}

/**
 * attempts：带线上地址加载配置的结果 [{ config, name, error, files }]，name 是所设的环境变量，
 * 加载失败时 error 是报错，成功时 files 是列出的用例文件；返回违规说明
 */
export function remoteUrlProblems(attempts, remote = REMOTE_CONFIGS) {
  return attempts.flatMap(({ config, name, error, files = [] }) => {
    const allowed = remote[config]?.[name]
    if (!allowed)
      return REFUSED.test(error ?? '')
        ? []
        : [
            `${config}: 设了 ${name} 时没有在加载时拒绝，本地签发的会话、夹具或付款流程可能发往线上站点。在 export default 之前加：if (process.env.STAGING_URL || process.env.PRODUCTION_URL) throw new Error('<名字> e2e only supports the isolated local server')。确实面向线上的配置登记到 scripts/check-playwright-local.mjs 的 REMOTE_CONFIGS${error ? `。加载结果：${error}` : ''}`,
          ]
    if (error || files.length === 0)
      return [`${config}: 设了 ${name} 时应能列出线上用例，却没有列出：${error ?? '清单为空'}`]
    return files
      .filter((file) => !allowed.test(file))
      .map((file) => `${config}: 设了 ${name} 时列出了不面向线上的用例 e2e/${file}（${HOW}）`)
  })
}

/** specs：e2e/ 下的全部用例文件；每个都要有配置在跑；required 里的都在冒烟里恰好出现一次，登记不缺项 */
export function coverageProblems(listed, specs, required = SMOKE_REQUIRED) {
  const problems = []
  const covered = new Set(Object.values(listed).flatMap((entries) => entries.map((e) => e.file)))
  for (const file of specs)
    if (!REMOTE.test(file) && !covered.has(file))
      problems.push(
        `e2e/${file}: 没有任何 Playwright 配置会跑它。合并前冒烟的用例写进 ${SMOKE_CONFIG} 的 PARTS（放较短的那份）；其余从 playwright.config.ts 的 testIgnore 去掉，或写进负责它的配置的 testMatch（docs/ci.md §6）`,
      )
  const parts = new Map()
  for (const { file, project } of listed[SMOKE_CONFIG] ?? [])
    parts.set(file, [...(parts.get(file) ?? []), project])
  for (const [file, projects] of parts)
    if (projects.length > 1)
      problems.push(
        `${SMOKE_CONFIG}: e2e/${file} 同时在 ${projects.join('、')} 里，会重复跑；只留一份`,
      )
  for (const file of required)
    if (!parts.has(file))
      problems.push(
        `${SMOKE_CONFIG}: 合并前必须跑的 e2e/${file} 不在冒烟清单里，把它写回 PARTS 的一份。确实要从合并前移走时，先从 scripts/check-playwright-local.mjs 的 SMOKE_REQUIRED 删掉它，并在提交说明里写明理由`,
      )
  const elsewhere = new Set(
    Object.entries(listed).flatMap(([config, entries]) =>
      config === SMOKE_CONFIG ? [] : entries.map(({ file }) => file),
    ),
  )
  for (const file of parts.keys())
    if (elsewhere.has(file) && !required.includes(file))
      problems.push(
        `${SMOKE_CONFIG}: e2e/${file} 在冒烟里跑，别的配置也在跑，但没有登记，以后从冒烟里漏掉不会被发现。在 scripts/check-playwright-local.mjs 的 SMOKE_REQUIRED 加一行 '${file}'；如果只该在冒烟里跑，改为写进 playwright.config.ts 的 testIgnore`,
      )
  return problems
}

const run = promisify(execFile)

/** 列出一个配置的用例；extra 是另加的环境变量 */
async function list(config, extra = {}) {
  const env = { ...process.env }
  // 后两个也会让冒烟配置拒绝加载，留着就看不出它是否拒绝了线上地址
  for (const name of [...REMOTE_VARS, 'E2E_REAL_TURNSTILE', 'CLOUDFLARE_ENV']) delete env[name]
  const { stdout } = await run(
    'pnpm',
    ['exec', 'playwright', 'test', '-c', config, '--list', '--reporter=json'],
    { cwd: WEB, env: { ...env, ...extra }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  )
  return listedFiles(stdout)
}

/** 带线上地址加载；地址是本机无效端口，不会连到任何站点 */
async function attempt(config, name) {
  try {
    const entries = await list(config, { [name]: 'http://127.0.0.1:9' })
    return { config, name, files: [...new Set(entries.map(({ file }) => file))] }
  } catch (error) {
    const output = `${error.stderr ?? ''}${error.stdout ?? ''}`
    return { config, name, error: /Error: [^\n"]+/.exec(output)?.[0] ?? error.message }
  }
}

/** 同时最多跑 4 个，按原顺序返回 */
async function pooled(tasks) {
  const results = []
  const queue = tasks.entries()
  const worker = async () => {
    for (const [index, task] of queue) results[index] = await task()
  }
  await Promise.all(Array.from({ length: 4 }, worker))
  return results
}

if (isMain(import.meta.url)) {
  const configs = readdirSync(WEB).filter((name) => /^playwright.*\.config\.ts$/.test(name))
  const results = await pooled([
    ...configs.map((config) => () => list(config)),
    ...configs.flatMap((config) => REMOTE_VARS.map((name) => () => attempt(config, name))),
  ])
  const listed = Object.fromEntries(configs.map((config, index) => [config, results[index]]))
  const attempts = results.slice(configs.length)
  const specs = readdirSync(E2E, { recursive: true }).filter((file) =>
    /\.(?:spec|test)\.[cm]?[jt]sx?$/.test(file),
  )
  const problems = [
    ...remoteListProblems(listed),
    ...remoteUrlProblems(attempts),
    ...coverageProblems(listed, specs),
  ]
  if (problems.length > 0) {
    console.error(`本地 Playwright 配置检查失败：\n${problems.join('\n')}`)
    process.exit(1)
  }
  console.log(
    `本地 Playwright 配置检查通过（${configs.length} 个配置，${specs.length} 个用例文件）`,
  )
}
