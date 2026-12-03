import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { nightlyProblems } from './check-nightly.mjs'

const current = readFileSync(
  join(import.meta.dirname, '..', '.github', 'workflows', 'nightly.yml'),
  'utf8',
)

test('当前 nightly.yml 通过', () => {
  assert.deepEqual(nightlyProblems(current), [])
})

test('旧结构（一个 job 串跑三套、只在 failure 时上传、无 cancelled）被拦下', () => {
  const old = `on: {}
jobs:
  e2e-full:
    runs-on: ubuntu-latest
    timeout-minutes: 45
    steps:
      - run: pnpm --filter @xuanxue/web test:e2e
      - run: pnpm --filter @xuanxue/web exec playwright test -c playwright.pvuv.config.ts
      - uses: actions/upload-artifact@v6
        if: failure()
  other:
    runs-on: ubuntu-latest
    steps:
      - run: echo
  notify-failure:
    needs: [e2e-full]
    timeout-minutes: 5
`
  const problems = nightlyProblems(old)
  assert.ok(problems.some((p) => p.includes('e2e-full: 一个 job 里有 2 条')))
  assert.ok(problems.some((p) => p.includes('failure() || cancelled()')))
  assert.ok(problems.some((p) => p.includes('other: 缺少 timeout-minutes')))
  assert.ok(problems.some((p) => p.includes('needs 缺少 other')))
})
