#!/usr/bin/env node
// 本地 Playwright 配置不许收进远程用例（replace-pvuv-with-template D5）：e2e/production/ 与 e2e/staging/ 下的用例
// 面向线上站点，只能由默认配置在设置 PRODUCTION_URL / STAGING_URL 时运行。其他配置改写 testMatch / testIgnore 时
// 容易把它们一并匹配进来（曾让本机与夜间的 pvuv 套件对着线上西方站跑），所以对每个 apps/web/playwright*.config.ts
// 在不设远程地址时执行 `playwright test --list`，列出的用例不得位于这两个目录。
// 同一份清单另查：e2e/ 下每个用例文件至少有一个配置在跑（默认配置排除、又没归进别的配置的文件会悄悄漏跑）；
// 冒烟两份不含同一个文件；必须合并前跑、别的配置也在跑的文件（SMOKE_REQUIRED）没有从冒烟里漏掉；继承冒烟配置的配置没有把它的两个项目一起带过去。
// 已有的例外记为欠账，只许减少：欠账不再出现时也报错，提示删掉该条。
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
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

/**
 * 必须在合并前跑的用例文件。又被别的配置（夜间全量等）覆盖的一定要登记：从冒烟分组里漏掉时别的配置仍会跑到它，
 * 「没有任何配置在跑」查不出来。只在冒烟里跑的文件漏掉时已有那条检查，可以不登记。
 */
export const SMOKE_REQUIRED = [
  'hydration.spec.ts',
  'hydration-clock.spec.ts',
  'hydration-query.spec.ts',
  'i18n-preference.spec.ts',
  'split-site-accounts.spec.ts',
  'stats-outlet.spec.ts',
  'token-referrer.spec.ts',
]

const HOW =
  '收紧该配置的 testMatch（如 /\\/e2e\\/<名字>\\.spec\\.ts$/）或在 testIgnore 中保留 **/production/** 与 **/staging/**'

/**
 * `--list --reporter=json` 的输出 → [{ file, project }]。file 是用例文件（相对 e2e/），
 * 不是用例定义所在的文件：用例可以定义在共用的 .ts 里（如 share-page-beacon.ts）。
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

if (isMain(import.meta.url)) {
  const env = { ...process.env }
  for (const name of ['STAGING_URL', 'PRODUCTION_URL']) delete env[name]
  const configs = readdirSync(WEB).filter((name) => /^playwright.*\.config\.ts$/.test(name))
  const listed = Object.fromEntries(
    configs.map((config) => [
      config,
      listedFiles(
        execFileSync(
          'pnpm',
          ['exec', 'playwright', 'test', '-c', config, '--list', '--reporter=json'],
          {
            cwd: WEB,
            env,
            encoding: 'utf8',
            maxBuffer: 64 * 1024 * 1024,
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        ),
      ),
    ]),
  )
  const specs = readdirSync(E2E, { recursive: true }).filter((file) =>
    /\.(?:spec|test)\.[cm]?[jt]sx?$/.test(file),
  )
  const problems = [...remoteListProblems(listed), ...coverageProblems(listed, specs)]
  if (problems.length > 0) {
    console.error(`本地 Playwright 配置检查失败：\n${problems.join('\n')}`)
    process.exit(1)
  }
  console.log(
    `本地 Playwright 配置检查通过（${configs.length} 个配置，${specs.length} 个用例文件）`,
  )
}
