import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  budgetDebtProblems,
  readBaseBudget,
  WEB_GZIP_INTRO_CAP_KIB,
} from './check-worker-budget-debt.mjs'

const budget = (gzipKiB) => ({
  web: { gzipKiB, startupMs: 500 },
  jobs: { gzipKiB: 950, startupMs: 500 },
})

test('不超过目标提交上的预算即通过，降低后不能再调回', () => {
  assert.deepEqual(budgetDebtProblems(budget(8400), budget(8500)), [])
  assert.deepEqual(budgetDebtProblems(budget(8400), budget(8400)), [])
  // 先降到 8400、再改回 8500：对照目标提交的 8400 失败
  assert.match(budgetDebtProblems(budget(8500), budget(8400)).join(), /超过目标提交上的预算 8400/)
})

test('目标提交还没有预算文件时以引入上限为准', () => {
  assert.deepEqual(budgetDebtProblems(budget(WEB_GZIP_INTRO_CAP_KIB), null), [])
  assert.match(budgetDebtProblems(budget(WEB_GZIP_INTRO_CAP_KIB + 1), null).join(), /引入上限/)
})

test('web 预算必须是数值，不能写 null 关掉检查', () => {
  for (const value of [null, '8000', undefined])
    assert.match(budgetDebtProblems(budget(value), budget(8500)).join(), /必须是数值/)
})

test('本仓库当前预算不超过引入上限；读不到基准提交时报错', () => {
  const current = JSON.parse(readFileSync(new URL('./worker-budget.json', import.meta.url), 'utf8'))
  assert.deepEqual(budgetDebtProblems(current, null), [])
  assert.throws(() => readBaseBudget(process.cwd(), 'f'.repeat(40)), /读不到基准提交/)
})
