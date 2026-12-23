import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { budgetDebtProblems, INTRO_CAPS_KIB, readBaseBudget } from './check-worker-budget-debt.mjs'

const budget = (web, jobs = 950, renderer = 1350) => ({
  web: { gzipKiB: web, startupMs: 500 },
  jobs: { gzipKiB: jobs, startupMs: 500 },
  'share-renderer': { gzipKiB: renderer, startupMs: 500 },
})

test('引入上限固定为 web 5400、jobs 950、share-renderer 1350 KiB（独立写死，改常量要过审查）', () => {
  assert.deepEqual(INTRO_CAPS_KIB, { web: 5400, jobs: 950, 'share-renderer': 1350 })
})

test('分享卡渲染 Worker 同样只许减少；目标提交还没有它时按引入上限', () => {
  assert.match(
    budgetDebtProblems(budget(5300, 950, 1351), budget(5400)).join(),
    /share-renderer\.gzipKiB=1351 超过目标提交上的预算 1350/,
  )
  const { 'share-renderer': _, ...withoutRenderer } = budget(5400)
  assert.deepEqual(budgetDebtProblems(budget(5300), withoutRenderer), [])
  assert.match(
    budgetDebtProblems(budget(5300, 950, 1400), withoutRenderer).join(),
    /share-renderer\.gzipKiB=1400 超过引入上限 1350/,
  )
})

test('不超过目标提交上的预算即通过，降低后不能再调回', () => {
  assert.deepEqual(budgetDebtProblems(budget(5300), budget(5400)), [])
  assert.match(
    budgetDebtProblems(budget(5400), budget(5300)).join(),
    /web\.gzipKiB=5400 超过目标提交上的预算 5300/,
  )
  assert.match(
    budgetDebtProblems(budget(5300, 951), budget(5400)).join(),
    /jobs\.gzipKiB=951 超过目标提交上的预算 950/,
  )
})

test('预算必须是数值，不能写 null 关掉检查', () => {
  for (const value of [null, '5000', undefined])
    assert.match(budgetDebtProblems(budget(value), budget(5400)).join(), /web\.gzipKiB 必须是数值/)
  assert.match(budgetDebtProblems(budget(5400, null), null).join(), /jobs\.gzipKiB 必须是数值/)
})

test('读不到基准提交时报错', () => {
  assert.throws(() => readBaseBudget(process.cwd(), 'f'.repeat(40)), /读不到基准提交/)
})

/** 临时 git 仓库里实际运行命令：先提交基准（可无预算文件），再写入当前预算，用 --base 对照 */
function runCli(baseBudget, currentBudget) {
  const root = mkdtempSync(join(tmpdir(), 'budget-debt-'))
  try {
    const git = (...args) => {
      const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
      assert.equal(result.status, 0, result.stderr)
    }
    mkdirSync(join(root, 'scripts/lib'), { recursive: true })
    for (const file of ['check-worker-budget-debt.mjs', 'lib/is-main.mjs'])
      copyFileSync(fileURLToPath(new URL(file, import.meta.url)), join(root, 'scripts', file))
    const write = (value) =>
      writeFileSync(join(root, 'scripts/worker-budget.json'), JSON.stringify(value))
    git('init', '-q')
    if (baseBudget) write(baseBudget)
    git('add', '-A')
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'base')
    write(currentBudget)
    const result = spawnSync(
      process.execPath,
      ['scripts/check-worker-budget-debt.mjs', '--base', 'HEAD'],
      { cwd: root, encoding: 'utf8' },
    )
    return { code: result.status, out: `${result.stdout}${result.stderr}` }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('命令：基准没有预算文件时 web 5400 通过、5401 失败，jobs 951 失败', () => {
  assert.equal(runCli(null, budget(5400)).code, 0)
  const web = runCli(null, budget(5401))
  assert.equal(web.code, 1)
  assert.match(web.out, /web\.gzipKiB=5401 超过引入上限 5400/)
  const jobs = runCli(null, budget(5400, 951))
  assert.equal(jobs.code, 1)
  assert.match(jobs.out, /jobs\.gzipKiB=951 超过引入上限 950/)
})

test('命令：基准已降到 5300 时改回 5400 失败', () => {
  const result = runCli(budget(5300), budget(5400))
  assert.equal(result.code, 1)
  assert.match(result.out, /超过目标提交上的预算 5300/)
  assert.equal(runCli(budget(5300), budget(5200)).code, 0)
})

test('本仓库当前预算不超过引入上限', () => {
  const current = JSON.parse(readFileSync(new URL('./worker-budget.json', import.meta.url), 'utf8'))
  assert.deepEqual(budgetDebtProblems(current, null), [])
})
