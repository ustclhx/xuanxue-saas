import assert from 'node:assert/strict'
import test from 'node:test'
import {
  coverageProblems,
  listedFiles,
  remoteListProblems,
  SMOKE_REQUIRED,
} from './check-playwright-local.mjs'

const local = [{ file: 'pvuv-privacy.spec.ts', project: 'chromium' }]
const production = [{ file: 'production/pvuv-privacy.spec.ts', project: 'chromium' }]
const staging = [{ file: 'staging/smoke.spec.ts', project: 'chromium' }]
const SMOKE = 'playwright.smoke.config.ts'

test('只列本地用例时通过', () => {
  assert.deepEqual(remoteListProblems({ 'playwright.pvuv.config.ts': local }, {}), [])
})

test('本地配置列出 production / staging 用例时报错，并说明怎么改', () => {
  const problems = remoteListProblems(
    { 'playwright.pvuv.config.ts': [...local, ...production, ...staging] },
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
  const listed = [{ file: 'unlock-return.spec.ts', project: 'smoke-2' }]
  assert.match(
    remoteListProblems({ 'playwright.unlock-return.config.ts': listed }, {}).join(),
    /实际跑的是冒烟用例/,
  )
  assert.deepEqual(remoteListProblems({ 'playwright.smoke.config.ts': listed }, {}), [])
})

test('没有任何配置跑的用例文件报错并写清放哪里；远程用例除外', () => {
  const listed = { [SMOKE]: [{ file: 'smoke.spec.ts', project: 'smoke-2' }] }
  const specs = ['smoke.spec.ts', 'smoke-reading-unlock.spec.ts', 'production/x.spec.ts']
  const problems = coverageProblems(listed, specs, [])
  assert.equal(problems.length, 1)
  assert.match(problems[0] ?? '', /e2e\/smoke-reading-unlock\.spec\.ts: 没有任何.*PARTS/)
  assert.deepEqual(
    coverageProblems({ ...listed, 'playwright.config.ts': [{ file: specs[1] }] }, specs, []),
    [],
  )
})

test('冒烟两份含同一个文件时报错', () => {
  const both = ['smoke-1', 'smoke-2'].map((project) => ({ file: 'smoke.spec.ts', project }))
  assert.match(
    coverageProblems({ [SMOKE]: both }, ['smoke.spec.ts'], []).join(),
    /smoke\.spec\.ts 同时在 smoke-1、smoke-2/,
  )
})

test('清单按用例文件归类：用例定义在共用文件里也算原文件，嵌套分组的项目都算', () => {
  const spec = (projectName) => ({ file: 'shared.ts', tests: [{ projectName }] })
  const json = JSON.stringify({
    config: { rootDir: '/w/e2e' },
    suites: [{ file: 'a.spec.ts', specs: [spec('p1')], suites: [{ specs: [spec('p2')] }] }],
  })
  assert.deepEqual(listedFiles(json, '/w/e2e'), [
    { file: 'a.spec.ts', project: 'p1' },
    { file: 'a.spec.ts', project: 'p2' },
  ])
})

test('必须合并前跑的文件从冒烟里漏掉时报错，即使默认配置仍覆盖它', () => {
  const smoke = SMOKE_REQUIRED.map((file) => ({ file, project: 'smoke-1' }))
  const full = SMOKE_REQUIRED.map((file) => ({ file, project: 'chromium' }))
  const check = (entries) =>
    coverageProblems({ [SMOKE]: entries, 'playwright.config.ts': full }, SMOKE_REQUIRED)
  assert.deepEqual(check(smoke), [])
  const problems = check(smoke.filter(({ file }) => file !== 'hydration.spec.ts'))
  assert.equal(problems.length, 1)
  assert.match(problems[0] ?? '', /e2e\/hydration\.spec\.ts 不在冒烟清单里.*SMOKE_REQUIRED/)
})

test('冒烟里跑、别的配置也在跑的文件没登记时报错；只在冒烟里跑的不用登记', () => {
  const smoke = ['a.spec.ts', 'only.spec.ts'].map((file) => ({ file, project: 'smoke-1' }))
  const listed = { [SMOKE]: smoke, 'playwright.config.ts': [{ file: 'a.spec.ts' }] }
  const problems = coverageProblems(listed, ['a.spec.ts', 'only.spec.ts'], [])
  assert.equal(problems.length, 1)
  assert.match(problems[0] ?? '', /e2e\/a\.spec\.ts .*没有登记.*加一行 'a\.spec\.ts'/)
})
