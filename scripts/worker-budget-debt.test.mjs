import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readBudgets } from './check-worker-budget.mjs'

// 项目改动：web 的 gzip 预算是存量欠账（模板默认 5400 KiB），只许往下调。
// 瘦身后把 scripts/worker-budget.json 的 web.gzipKiB 调低，并同步调低这里的上限。
const WEB_GZIP_DEBT_KIB = 8500

test('web gzip 预算只许减少，不得高于记账的欠账上限', () => {
  const budgets = readBudgets()
  assert.ok(
    budgets.web.gzipKiB <= WEB_GZIP_DEBT_KIB,
    `web.gzipKiB=${budgets.web.gzipKiB} 高于欠账上限 ${WEB_GZIP_DEBT_KIB}：要瘦身，不要调高预算`,
  )
  assert.equal(budgets.jobs.gzipKiB, 950, 'jobs 沿用模板值 950 KiB')
})
