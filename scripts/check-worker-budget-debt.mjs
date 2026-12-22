// Worker 体积预算只许减少（项目改动，模板默认 web gzipKiB 为 5400；本项目 web 存量超标记成欠账）。
// 用法：
//   node scripts/check-worker-budget-debt.mjs                 pnpm check：只查引入上限（web 8500、jobs 950），预算须为数值
//   node scripts/check-worker-budget-debt.mjs --base <提交>   CI lint：对照目标提交上的预算，不得调高；目标还没有预算文件时按引入上限
// 合并前对照方式同 scripts/check-test-copy.mjs 的 --base（ci.yml 的 lint 作业「Worker budget must not grow」）。
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain } from './lib/is-main.mjs'

export const BUDGET_FILE = 'scripts/worker-budget.json'
/**
 * 引入时的 gzip 上限（KiB）：web 是 2026-12-19 实测 8397 KiB 的欠账，jobs 沿用模板值；
 * share-renderer 是分享卡渲染 Worker（openspec web-worker-slim），2026-12-22 实测 1231 KiB 加余量
 */
export const INTRO_CAPS_KIB = { web: 8500, jobs: 950, 'share-renderer': 1350 }

/** current / base 为预算文件内容（对象）；base 为 null 表示目标提交还没有预算文件。返回问题列表。 */
export function budgetDebtProblems(current, base) {
  const problems = []
  for (const [name, introCap] of Object.entries(INTRO_CAPS_KIB)) {
    const value = current?.[name]?.gzipKiB
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      problems.push(
        `${BUDGET_FILE}：${name}.gzipKiB 必须是数值（现为 ${JSON.stringify(value)}），不能改成 null 关掉检查`,
      )
      continue
    }
    const baseValue = base?.[name]?.gzipKiB
    const fromBase = typeof baseValue === 'number' && Number.isFinite(baseValue)
    const cap = fromBase ? baseValue : introCap
    if (value > cap)
      problems.push(
        `${BUDGET_FILE}：${name}.gzipKiB=${value} 超过${fromBase ? '目标提交上的预算' : '引入上限'} ${cap} KiB。本项目预算只许减少：包变大时先瘦身（见 docs/ci.md §3），不要调高预算`,
      )
  }
  return problems
}

/** 读目标提交上的预算文件；提交存在但没有该文件时返回 null，提交读不到时抛错 */
export function readBaseBudget(root, ref) {
  const commit = spawnSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: root })
  if (commit.status !== 0)
    throw new Error(`读不到基准提交 ${ref}（需要完整历史，checkout 设 fetch-depth: 0）`)
  const shown = spawnSync('git', ['show', `${ref}:${BUDGET_FILE}`], { cwd: root, encoding: 'utf8' })
  if (shown.status !== 0) return null
  return JSON.parse(shown.stdout)
}

if (isMain(import.meta.url)) {
  const root = process.cwd()
  const current = JSON.parse(readFileSync(join(root, BUDGET_FILE), 'utf8'))
  const baseIndex = process.argv.indexOf('--base')
  let base = null
  try {
    if (baseIndex > 0) base = readBaseBudget(root, process.argv[baseIndex + 1] ?? '')
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
  const problems = budgetDebtProblems(current, base)
  for (const line of problems) console.error(line)
  if (problems.length) process.exit(1)
  console.log(
    `Worker 体积预算 ${Object.keys(INTRO_CAPS_KIB)
      .map((name) => `${name} ${current[name].gzipKiB} KiB`)
      .join('、')}，未超过${base ? '目标提交上的预算' : '引入上限'}`,
  )
}
