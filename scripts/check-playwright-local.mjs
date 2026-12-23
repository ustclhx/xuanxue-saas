#!/usr/bin/env node
// 本地 Playwright 配置不许收进远程用例（replace-pvuv-with-template D5）：e2e/production/ 与 e2e/staging/ 下的用例
// 面向线上站点，只能由默认配置在设置 PRODUCTION_URL / STAGING_URL 时运行。其他配置改写 testMatch / testIgnore 时
// 容易把它们一并匹配进来（曾让本机与夜间的 pvuv 套件对着线上西方站跑），所以对每个 apps/web/playwright*.config.ts
// 在不设远程地址时执行 `playwright test --list`，列出的用例不得位于这两个目录。
// 另查继承冒烟配置的配置没有把它的两个项目一起带过去。
// 已有的例外记为欠账，只许减少：欠账不再出现时也报错，提示删掉该条。
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isMain } from './lib/is-main.mjs'

const WEB = join(import.meta.dirname, '..', 'apps', 'web')
const REMOTE = /›\s+((?:production|staging)\/[^\s:]+)/

/** 合并前冒烟的配置与它的项目名（两份并行，docs/ci.md §3） */
const SMOKE_CONFIG = 'playwright.smoke.config.ts'
const SMOKE_PROJECT = /^\s*\[smoke-\d+\] ›/m

/** 欠账：配置文件 → 允许暂时列出的远程用例文件 */
export const DEBT = {
  // 冒烟配置的 testMatch 'smoke.spec.ts' 同时匹配到生产只读冒烟；它只用相对地址访问本地服务器，不碰线上
  [SMOKE_CONFIG]: ['production/smoke.spec.ts'],
}

const HOW =
  '收紧该配置的 testMatch（如 /\\/e2e\\/<名字>\\.spec\\.ts$/）或在 testIgnore 中保留 **/production/** 与 **/staging/**'

/** listed：配置文件 → --list 输出；返回违规说明 */
export function remoteListProblems(listed, debt = DEBT) {
  const problems = []
  for (const [config, output] of Object.entries(listed)) {
    if (config !== SMOKE_CONFIG && SMOKE_PROJECT.test(output))
      problems.push(
        `${config}: 继承了冒烟配置的项目，实际跑的是冒烟用例而不是自己的 testMatch；写 projects: base.projects（base 来自 playwright.config.ts）`,
      )
    const files = new Set(
      output
        .split('\n')
        .map((line) => REMOTE.exec(line)?.[1])
        .filter(Boolean),
    )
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

if (isMain(import.meta.url)) {
  const env = { ...process.env }
  for (const name of ['STAGING_URL', 'PRODUCTION_URL']) delete env[name]
  const configs = readdirSync(WEB).filter((name) => /^playwright.*\.config\.ts$/.test(name))
  const listed = Object.fromEntries(
    configs.map((config) => [
      config,
      execFileSync('pnpm', ['exec', 'playwright', 'test', '-c', config, '--list'], {
        cwd: WEB,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    ]),
  )
  const problems = remoteListProblems(listed)
  if (problems.length > 0) {
    console.error(`本地 Playwright 配置检查失败：\n${problems.join('\n')}`)
    process.exit(1)
  }
  console.log(`本地 Playwright 配置检查通过（${configs.length} 个配置）`)
}
