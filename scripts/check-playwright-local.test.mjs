import assert from 'node:assert/strict'
import test from 'node:test'
import { remoteListProblems } from './check-playwright-local.mjs'

const local = '  [chromium] › pvuv-privacy.spec.ts:66:5 › pvuv 上报（arcanumber.com）\n'
const production = '  [chromium] › production/pvuv-privacy.spec.ts:20:3 › pvuv 上报不含令牌\n'
const staging = '  [chromium] › staging/smoke.spec.ts:5:3 › staging 冒烟\n'

test('只列本地用例时通过', () => {
  assert.deepEqual(remoteListProblems({ 'playwright.pvuv.config.ts': local }, {}), [])
})

test('本地配置列出 production / staging 用例时报错，并说明怎么改', () => {
  const problems = remoteListProblems(
    { 'playwright.pvuv.config.ts': local + production + staging },
    {},
  )
  assert.equal(problems.length, 2)
  assert.match(problems[0] ?? '', /e2e\/production\/pvuv-privacy\.spec\.ts.*testMatch/)
  assert.match(problems[1] ?? '', /e2e\/staging\/smoke\.spec\.ts/)
})

test('欠账只许减少：登记的例外放行，不再出现时要求删掉', () => {
  const debt = { 'playwright.smoke.config.ts': ['production/pvuv-privacy.spec.ts'] }
  assert.deepEqual(remoteListProblems({ 'playwright.smoke.config.ts': production }, debt), [])
  assert.match(
    remoteListProblems({ 'playwright.smoke.config.ts': local }, debt).join(),
    /已不再列出.*DEBT/,
  )
})

test('继承冒烟配置却带着它的项目时报错；冒烟配置自己不算', () => {
  const listed = '  [smoke-2] › unlock-return.spec.ts:25:1 › 用例\n'
  assert.match(
    remoteListProblems({ 'playwright.unlock-return.config.ts': listed }, {}).join(),
    /实际跑的是冒烟用例/,
  )
  assert.deepEqual(remoteListProblems({ 'playwright.smoke.config.ts': listed }, {}), [])
})
