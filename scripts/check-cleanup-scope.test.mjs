import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import {
  CORE_JOB_DATA_FUNCTIONS,
  checkCleanupScope,
  findScopeProblems,
  isTestFile,
  parseBillingJobs,
  parseJobsSchedule,
} from './check-cleanup-scope.mjs'

const ROOT = resolve(import.meta.dirname, '..')

const inTest = (...source) =>
  findScopeProblems(source.join('\n')).map((p) => `${p.reason}:${p.line}`)
const inProduction = (...source) =>
  findScopeProblems(source.join('\n'), { test: false }).map((p) => `${p.reason}:${p.line}`)

test('测试中不限范围的调用被拦下，带范围或注明原因的豁免放行', () => {
  assert.deepEqual(
    inTest(
      'await cleanupExpiredWorkspaces(a.db)',
      'await cleanupExpiredWorkspaces(a.db, { batchSize: 1 })',
      'await cleanupExpiredWorkspaces(a.db, { workspaceIds: [id] })',
      'await cleanupExpiredWorkspaces(db, {',
      '  retentionDays,',
      '  workspaceIds: [owner.workspaceId],',
      '})',
      '// cleanup-scope: unscoped-ok 上限为 0',
      'await cleanupExpiredWorkspaces(db, { workspaceCap: 0 })',
      'await cleanupExpiredWorkspaces(db, options)',
    ),
    ['unscoped:1', 'unscoped:2', 'unscoped:10'],
  )
})

test('workspaceIds 为 undefined 等于不限范围', () => {
  assert.deepEqual(
    inTest(
      'await cleanupExpiredWorkspaces(db, { workspaceIds: undefined })',
      'await cleanupExpiredWorkspaces(db, { batchSize: 1, workspaceIds: void 0 })',
      'await cleanupExpiredWorkspaces(db, { workspaceIds: ids })',
    ),
    ['undefined-scope:1', 'undefined-scope:2'],
  )
})

test('豁免注释必须写明原因', () => {
  assert.deepEqual(
    inTest(
      '// cleanup-scope: unscoped-ok',
      'await cleanupExpiredWorkspaces(db, { workspaceCap: 0 })',
      '// cleanup-scope: unscoped-ok   ',
      'await cleanupExpiredWorkspaces(db, { workspaceCap: 0 })',
      '// cleanup-scope: unscoped-ok 只观察 SQL',
      'await cleanupExpiredWorkspaces(db, { workspaceCap: 0 })',
    ),
    ['allow-without-reason:2', 'allow-without-reason:4'],
  )
})

test('脱离调用括号的引用被拦下：赋值、属性值、call/apply/bind', () => {
  assert.deepEqual(
    inTest(
      'const purge = cleanupExpiredWorkspaces',
      'let fn; fn = cleanupExpiredWorkspaces',
      'const jobs = { run: cleanupExpiredWorkspaces }',
      'await cleanupExpiredWorkspaces.call(null, db)',
      'await cleanupExpiredWorkspaces.apply(null, [db])',
      'const bound = cleanupExpiredWorkspaces.bind(null, db)',
    ),
    ['reference:1', 'reference:2', 'reference:3', 'reference:4', 'reference:5', 'reference:6'],
  )
})

test('mock、断言、比较与函数定义不算引用；字符串里的括号不影响参数范围', () => {
  assert.deepEqual(
    inTest(
      "vi.mock('@xuanxue/auth', () => ({ cleanupExpiredWorkspaces: vi.fn() }))",
      'vi.mocked(cleanupExpiredWorkspaces).mockRejectedValue(new Error("x"))',
      'expect(cleanupExpiredWorkspaces).toHaveBeenCalled()',
      'if (fn === cleanupExpiredWorkspaces) {}',
      'const f: typeof cleanupExpiredWorkspaces = vi.fn()',
      'export async function cleanupExpiredWorkspaces(db, opts) {}',
      "await cleanupExpiredWorkspaces(db, { label: ')', workspaceIds: [id] })",
    ),
    [],
  )
})

test('改名导入会绕过检查，直接拒绝', () => {
  assert.deepEqual(inTest("import { cleanupExpiredWorkspaces as purge } from '@xuanxue/auth'"), [
    'alias:0',
  ])
})

test('生产代码不得传 workspaceIds；不传与函数定义放行', () => {
  assert.deepEqual(
    inProduction(
      'export async function cleanupExpiredWorkspaces(db, { workspaceIds } = {}) {}',
      'await cleanupExpiredWorkspaces(db, { cleanupShareCards })',
      'await cleanupExpiredWorkspaces(db, { workspaceIds: [id] })',
      'await cleanupExpiredWorkspaces(db, {',
      '  workspaceIds,',
      '})',
      'const purge = cleanupExpiredWorkspaces',
    ),
    ['production-scope:3', 'production-scope:4'],
  )
})

test('只按测试文件规则扫描测试', () => {
  assert.ok(isTestFile('packages/auth/test/ai-content-cleanup.test.ts'))
  assert.ok(isTestFile('apps/web/e2e/fixtures.ts'))
  assert.ok(isTestFile('packages/auth/probe/cleanup.probe.ts'))
  assert.ok(!isTestFile('apps/jobs/src/cron/workspace-cleanup.ts'))
})

test('cleanupFiles 与 retryDeletionCleanup 按各自的范围选项检查，规则与口子封堵相同', () => {
  const named = (problems) => problems.map((p) => `${p.name}:${p.reason}:${p.line}`)
  assert.deepEqual(
    named(
      findScopeProblems(
        [
          'await cleanupFiles(db, storage)',
          'await cleanupFiles(db, storage, { workspaceIds: [ws] })',
          'await cleanupFiles(db, storage, { workspaceIds: undefined })',
          'await cleanupFiles(db, storage, options)',
          '// cleanup-scope: unscoped-ok 对象上限为 0',
          'await cleanupFiles(db, storage, { objectCap: 0 })',
          '// cleanup-scope: unscoped-ok',
          'await cleanupFiles(db, storage, { objectCap: 0 })',
          'const run = cleanupFiles',
          'await retryDeletionCleanup(db, kv)',
          'await retryDeletionCleanup(db, kv, { workspaceIds: [ws] })',
          'await retryDeletionCleanup(db, kv, { manifestIds: [id] })',
          'await retryDeletionCleanup(db, kv, { manifestIds: void 0 })',
          'await retryDeletionCleanup.call(null, db, kv)',
          "import { retryDeletionCleanup as retry } from '@xuanxue/auth'",
        ].join('\n'),
      ),
    ),
    [
      'cleanupFiles:reference:9',
      'cleanupFiles:unscoped:1',
      'cleanupFiles:undefined-scope:3',
      'cleanupFiles:unscoped:4',
      'cleanupFiles:allow-without-reason:8',
      'retryDeletionCleanup:alias:0',
      'retryDeletionCleanup:reference:14',
      'retryDeletionCleanup:unscoped:10',
      'retryDeletionCleanup:unscoped:11',
      'retryDeletionCleanup:undefined-scope:13',
    ],
  )
  assert.deepEqual(
    inProduction(
      'const { guard } = await cleanupFiles(context.db.business(), files)',
      'await cleanupFiles(db, files, { workspaceIds: [id] })',
      'await retryDeletionCleanup(context.db.business(), context.cache)',
      'await retryDeletionCleanup(db, kv, { manifestIds })',
    ),
    ['production-scope:2', 'production-scope:4'],
  )
})

test('src/node 下或 .node.ts 文件从 vitest 做值导入时按测试规则检查', () => {
  assert.ok(isTestFile('apps/web/src/node/storage-http.node.ts', "import { it } from 'vitest'"))
  assert.ok(isTestFile('apps/web/src/node/helper.ts', "import { expect, it } from 'vitest'"))
  assert.ok(isTestFile('apps/jobs/src/smtp.node.ts', "import * as vitest from 'vitest'"))
  assert.ok(
    isTestFile(
      'apps/web/src/node/sentry-http.node.ts',
      ['import { type TestContext,', '  beforeAll,', "} from 'vitest'"].join('\n'),
    ),
  )
  assert.ok(
    !isTestFile('apps/web/src/node/runtime.ts', "import { defineConfig } from 'vitest/config'"),
  )
  assert.ok(
    !isTestFile(
      'apps/jobs/src/cron/files-cleanup.ts',
      "import { cleanupFiles } from '@xuanxue/storage'",
    ),
  )
})

test('只导入 vitest 类型、或不在 src/node 与 .node.ts 的文件仍按生产规则检查', () => {
  for (const source of [
    "import type { TestContext } from 'vitest'",
    "import type {\n  TestContext,\n} from 'vitest'",
    "import { type TestContext, type Mock } from 'vitest'",
  ]) {
    assert.ok(!isTestFile('apps/web/src/node/runtime.ts', source), source)
    assert.ok(!isTestFile('apps/jobs/src/smtp.node.ts', source), source)
  }
  // 路径不在 src/node、也不是 .node.ts：即使做值导入也不按测试文件放行
  assert.ok(!isTestFile('apps/jobs/src/cron/workspace-cleanup.ts', "import { vi } from 'vitest'"))
  assert.ok(!isTestFile('packages/billing/src/cron.ts', "import { expect } from 'vitest'"))
  // 反向规则仍然生效：生产文件只导入 vitest 类型、却传了只供测试的范围选项
  const root = mkdtempSync(join(tmpdir(), 'cleanup-scope-'))
  try {
    const cron = join(root, 'apps/jobs/src/cron')
    mkdirSync(cron, { recursive: true })
    writeFileSync(
      join(cron, 'hold-sweep.ts'),
      [
        "import type { Mock } from 'vitest'",
        'export const run = (db) => runHoldSweep(db, undefined, { workspaceIds: [] })',
      ].join('\n'),
    )
    const node = join(root, 'apps/web/src/node')
    mkdirSync(node, { recursive: true })
    writeFileSync(
      join(node, 'cleanup.node.ts'),
      [
        "import { it } from 'vitest'",
        "it('cleans', () => purgeDeletedUserAiContent(db, { userIds: [id] }))",
      ].join('\n'),
    )
    assert.deepEqual(
      checkCleanupScope(root).map((p) => `${p.file}:${p.name}:${p.reason}`),
      ['apps/jobs/src/cron/hold-sweep.ts:runHoldSweep:production-scope'],
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('purgeDeletedUserAiContent、runHoldSweep 与 purgeDeletedPersonalWorkspaceShareCards 按各自的范围选项检查', () => {
  const named = (problems) => problems.map((p) => `${p.name}:${p.reason}:${p.line}`)
  assert.deepEqual(
    named(
      findScopeProblems(
        [
          'await purgeDeletedUserAiContent(db, { batchSize: 1 })',
          'await purgeDeletedUserAiContent(db, { batchSize: 1, userIds: [member.id] })',
          'await purgeDeletedUserAiContent(db, { workspaceIds: [ws] })',
          'await runHoldSweep(db)',
          'await runHoldSweep(db, now, { cap: 2, workspaceIds })',
          'await runHoldSweep(db, now, { workspaceIds: undefined })',
          '// cleanup-scope: unscoped-ok 上限为 0',
          'await runHoldSweep(db, now, { cap: 0 })',
          'await purgeDeletedPersonalWorkspaceShareCards(db, cleanup)',
          'await purgeDeletedPersonalWorkspaceShareCards(db, cleanup, target.id)',
          'await purgeDeletedPersonalWorkspaceShareCards(db, cleanup, undefined, { workspaceIds })',
          'const sweep = runHoldSweep',
        ].join('\n'),
      ),
    ),
    [
      'purgeDeletedUserAiContent:unscoped:1',
      'purgeDeletedUserAiContent:unscoped:3',
      'runHoldSweep:reference:12',
      'runHoldSweep:unscoped:4',
      'runHoldSweep:undefined-scope:6',
      'purgeDeletedPersonalWorkspaceShareCards:unscoped:9',
      'purgeDeletedPersonalWorkspaceShareCards:unscoped:10',
    ],
  )
  assert.deepEqual(
    inProduction(
      'const { guard, ...deletedUsers } = await purgeDeletedUserAiContent(db)',
      'await purgeDeletedUserAiContent(db, { userIds })',
      'run: (c) => runHoldSweep(c.db, c.now),',
      'run: (c) => runHoldSweep(c.db, c.now, { workspaceIds: [id] }),',
      'await purgeDeletedPersonalWorkspaceShareCards(options.db, cleanup, fresh.user.id, { maxIndexes: 20 })',
      'await purgeDeletedPersonalWorkspaceShareCards(db, cleanup, undefined, { workspaceIds })',
    ),
    ['production-scope:2', 'production-scope:4', 'production-scope:6'],
  )
})

test('billing 的 runCreditExpiration、runSubscriptionReconciliation 与 clearResolvedRefundContacts 按 workspaceIds 检查', () => {
  const named = (problems) => problems.map((p) => `${p.name}:${p.reason}:${p.line}`)
  assert.deepEqual(
    named(
      findScopeProblems(
        [
          'await runCreditExpiration(db, now, { cap: 1 })',
          'await runCreditExpiration(db, now, { cap: 1, workspaceIds: [ws] })',
          'await runSubscriptionReconciliation(db, { paypal: provider }, { now: () => now })',
          'await runSubscriptionReconciliation(db, { paypal: provider }, { now: () => now, workspaceIds: [ws] })',
          'await clearResolvedRefundContacts(db, now)',
          'await clearResolvedRefundContacts(db, now, { workspaceIds: undefined })',
          '// cleanup-scope: unscoped-ok 只作用于回滚的事务内的空临时表',
          'await clearResolvedRefundContacts(db, now, { cap: 0 })',
          'const expire = runCreditExpiration',
        ].join('\n'),
      ),
    ),
    [
      'runCreditExpiration:reference:9',
      'runCreditExpiration:unscoped:1',
      'runSubscriptionReconciliation:unscoped:3',
      'clearResolvedRefundContacts:unscoped:5',
      'clearResolvedRefundContacts:undefined-scope:6',
    ],
  )
  // apps/jobs 的生产 cron 不传；传入即报错
  assert.deepEqual(
    inProduction(
      'run: (c) => runCreditExpiration(c.db, c.now),',
      'run: (c) => runCreditExpiration(c.db, c.now, { workspaceIds: [id] }),',
      'runSubscriptionReconciliation(payments(c).db, payments(c).providers, { alert: c.alert, now: () => c.now })',
      'runSubscriptionReconciliation(db, providers, { now: () => c.now, workspaceIds })',
      'run: (c) => clearResolvedRefundContacts(payments(c).db, c.now),',
      'run: (c) => clearResolvedRefundContacts(payments(c).db, c.now, { workspaceIds: [] }),',
    ),
    ['production-scope:2', 'production-scope:4', 'production-scope:6'],
  )
})

test('billing 的 runPendingCompensations、runAnnualGrants 与 runCreditReconciliation 按 workspaceIds 检查', () => {
  const named = (problems) => problems.map((p) => `${p.name}:${p.reason}:${p.line}`)
  assert.deepEqual(
    named(
      findScopeProblems(
        [
          'await runPendingCompensations({ db, providers: { stripe: provider } })',
          'await runPendingCompensations({ db, providers: { stripe: provider }, workspaceIds: [ws] })',
          'await runAnnualGrants(db, now)',
          'await runAnnualGrants(db, now, { workspaceIds: [ws] })',
          'await runCreditReconciliation(db, { alert })',
          'await runCreditReconciliation(db, { alert, workspaceIds: undefined })',
          '// cleanup-scope: unscoped-ok 只作用于会话内的空临时表',
          'await runCreditReconciliation(db)',
          'const compensate = runPendingCompensations',
        ].join('\n'),
      ),
    ),
    [
      'runPendingCompensations:reference:9',
      'runPendingCompensations:unscoped:1',
      'runAnnualGrants:unscoped:3',
      'runCreditReconciliation:unscoped:5',
      'runCreditReconciliation:undefined-scope:6',
    ],
  )
  // apps/jobs 的生产 cron 不传；传入即报错
  assert.deepEqual(
    inProduction(
      "['compensation', () => runPendingCompensations(context)],",
      "['compensation', () => runPendingCompensations({ ...context, workspaceIds })],",
      'runAnnualGrants(payments(c).db, c.now, { alert: c.alert })',
      'runAnnualGrants(payments(c).db, c.now, { alert: c.alert, workspaceIds: [id] })',
      'run: (c) => runCreditReconciliation(c.db, { alert: c.alert }),',
      'run: (c) => runCreditReconciliation(c.db, { alert: c.alert, workspaceIds: [] }),',
    ),
    ['production-scope:2', 'production-scope:4', 'production-scope:6'],
  )
})

const JOBS = [
  { id: 'hold_sweep', cron: 'BILLING_RETRY_CRON', fn: 'runHoldSweep', fromBilling: true },
  {
    id: 'delivery_recovery',
    cron: 'BILLING_RETRY_CRON',
    fn: 'recoverBillingDeliveries',
    fromBilling: false,
  },
  {
    id: 'pending_captures',
    cron: 'BILLING_RETRY_CRON',
    fn: 'runPendingCaptures',
    fromBilling: true,
  },
  {
    id: 'credit_reconciliation',
    cron: 'BILLING_DAILY_CRON',
    fn: 'runCreditReconciliation',
    fromBilling: true,
  },
]
const runner = (path, ...source) =>
  findScopeProblems(source.join('\n'), { path, jobs: JOBS }).map(
    (p) => `${p.reason}:${p.line}${p.detail ? `:${p.detail}` : ''}`,
  )
const INTEGRATION = 'apps/jobs/test/x.integration.test.ts'
const UNIT = 'apps/jobs/test/x.unit.test.ts'
const SCOPED_MOCK = [
  "vi.mock('@xuanxue/billing', async (original) => {",
  '  const actual = await original()',
  '  return {',
  '    ...actual,',
  '    runPendingCaptures: (ctx, now, options) =>',
  '      actual.runPendingCaptures(ctx, now, { ...options, workspaceIds: [ws] }),',
  '  }',
  '})',
]

test('补收款须带范围', () => {
  assert.deepEqual(
    inTest(
      'await runPendingCaptures(ctx, now)',
      'await runPendingCaptures(ctx, now, { limit: 2, workspaceIds: [ws] })',
    ),
    ['unscoped:1'],
  )
  assert.deepEqual(
    inProduction(
      'runPendingCaptures({ ...payments(c), enabledProviders }, c.now)',
      'runPendingCaptures(ctx, c.now, { workspaceIds: [id] })',
    ),
    ['production-scope:2'],
  )
})

test('经计费入口只跑换掉并限域的任务时放行', () => {
  assert.deepEqual(
    runner(
      INTEGRATION,
      ...SCOPED_MOCK,
      "const jobs = BILLING_JOBS.filter((job) => job.id === 'pending_captures')",
      'await runBillingJobGroup(jobs, env, features)',
    ),
    [],
  )
  // 单元测试（不接数据库）把整组包内任务都换成替身，jobs 内部任务照常运行
  assert.deepEqual(
    runner(
      UNIT,
      "vi.mock('@xuanxue/billing', async (original) => ({",
      '  ...(await original()),',
      '  runHoldSweep: mocks.hold,',
      '  runPendingCaptures: mocks.captures,',
      '}))',
      'await runBillingSchedule(BILLING_RETRY_CRON, env)',
    ),
    [],
  )
})

test('原样透传真实模块、只在注释里写声明都不算换掉', () => {
  // 原样返回真实模块
  assert.deepEqual(
    runner(
      INTEGRATION,
      "vi.mock('@xuanxue/billing', async (original) => {",
      '  const actual = await original()',
      '  return actual',
      '})',
      "const jobs = BILLING_JOBS.filter((job) => job.id === 'pending_captures')",
      'await runBillingJobGroup(jobs, env, features)',
    ),
    ['runner-unmocked:6:runPendingCaptures'],
  )
  // 属性原样指回真实函数
  assert.deepEqual(
    runner(
      UNIT,
      "vi.mock('@xuanxue/billing', async (original) => {",
      '  const actual = await original()',
      '  return { ...actual, runHoldSweep: actual.runHoldSweep, runPendingCaptures: vi.fn(actual.runPendingCaptures) }',
      '})',
      'await runBillingSchedule(BILLING_RETRY_CRON, env)',
    ),
    ['runner-unmocked:5:runHoldSweep', 'runner-unmocked:5:runPendingCaptures'],
  )
  // 声明只写在注释里
  assert.deepEqual(
    runner(
      INTEGRATION,
      "// vi.mock('@xuanxue/billing', () => ({ runPendingCaptures: vi.fn() }))",
      "/* vi.mock('@xuanxue/billing', () => ({ runPendingCaptures: vi.fn() })) */",
      "const jobs = BILLING_JOBS.filter((job) => job.id === 'pending_captures')",
      'await runBillingJobGroup(jobs, env, features)',
    ),
    ['runner-unmocked:4:runPendingCaptures'],
  )
})

test('整组调度漏换的任务、集成测试跑 jobs 内部任务、看不出跑哪些任务都被拦下', () => {
  assert.deepEqual(
    runner(INTEGRATION, ...SCOPED_MOCK, 'await runBillingSchedule(BILLING_RETRY_CRON, env)'),
    ['runner-unmocked:9:runHoldSweep', 'runner-local-job:9:delivery_recovery'],
  )
  // 触发器不是常量时按全部任务核对
  assert.deepEqual(runner(UNIT, ...SCOPED_MOCK, 'await runBillingSchedule(cron, env)'), [
    'runner-unmocked:9:runHoldSweep',
    'runner-unmocked:9:runCreditReconciliation',
  ])
  assert.deepEqual(
    runner(INTEGRATION, ...SCOPED_MOCK, 'await runBillingJobGroup(jobs, env, features)'),
    ['runner-unknown-jobs:9'],
  )
  assert.deepEqual(
    runner(
      INTEGRATION,
      '// cleanup-scope: unscoped-ok 任务全是替身',
      'await runBillingSchedule(BILLING_RETRY_CRON, env)',
      '// cleanup-scope: unscoped-ok',
      'await runBillingJobGroup(jobs, env, features)',
    ),
    ['allow-without-reason:4'],
  )
})

test('从 jobs 源码读出每个计费任务运行的函数与来源', () => {
  const jobs = parseBillingJobs(readFileSync(join(ROOT, 'apps/jobs/src/billing.ts'), 'utf8'))
  assert.ok(jobs.length >= 10)
  assert.deepEqual(
    jobs.find((job) => job.id === 'pending_captures'),
    {
      id: 'pending_captures',
      cron: 'BILLING_RETRY_CRON',
      fn: 'runPendingCaptures',
      fromBilling: true,
    },
  )
  assert.equal(jobs.find((job) => job.id === 'delivery_recovery')?.fromBilling, false)
})

test('积分包激活按 planIds 检查', () => {
  assert.deepEqual(
    inTest(
      "await activateCreditPackMappings(fixture, 'paypal')",
      "await activateCreditPackMappings(fixture, 'paypal', { planIds })",
    ),
    ['unscoped:1'],
  )
  assert.deepEqual(
    inProduction(
      "await activateCreditPackMappings(db, 'paypal')",
      "await activateCreditPackMappings(db, 'paypal', { planIds: [id] })",
    ),
    ['production-scope:2'],
  )
})

const SCHEDULE = parseJobsSchedule([
  "export const HEARTBEAT_CRON = '*/5 * * * *'",
  "export const BILLING_RETRY_CRON = '*/10 * * * *'\nexport const BILLING_DAILY_CRON = '0 4 * * *'",
  "export const WORKSPACE_CLEANUP_CRON = '0 3 * * *'\nexport const METRICS_DAILY_CRON = WORKSPACE_CLEANUP_CRON",
  [
    'export const CORE_TASK_GROUP_JOBS = {',
    "  '*/5 * * * *': ['deletion-cleanup', 'heartbeat'],",
    "  '*/10 * * * *': ['billing', 'files-cleanup'],",
    "  '0 3 * * *': [",
    "    'workspace-maintenance',",
    "    'metrics-daily',",
    '  ],',
    "  '0 4 * * *': ['billing', 'new-cleanup'],",
    '}',
  ].join('\n'),
  [
    'export const CRON_TASK_GROUPS = {',
    "  reduced: new Map([['*/30 * * * *', [HEARTBEAT_CRON, BILLING_RETRY_CRON]]]),",
    '}',
  ].join('\n'),
  [
    "import { retryDeletionCleanup } from '@xuanxue/auth'",
    'import {',
    '  cleanupExpiredWorkspaces,',
    '  purgeDeletedPersonalWorkspaceShareCards,',
    '  purgeDeletedUserAiContent,',
    "} from '@xuanxue/auth'",
    "import { cleanupFiles } from '@xuanxue/storage'",
    "import { reportBulkJob } from '../bulk-jobs.ts'",
  ].join('\n'),
])
const ENTRY_IMPORT = "import worker from '../src/index.ts'"
// 第 1 行固定是入口导入，用例从第 2 行开始
const entry = (...source) =>
  findScopeProblems([ENTRY_IMPORT, ...source].join('\n'), {
    path: 'apps/jobs/test/x.test.ts',
    jobs: JOBS,
    schedule: SCHEDULE,
  }).map((p) => `${p.reason}:${p.line}${p.detail ? `:${p.detail}` : ''}`)
const scheduled = (cron) =>
  `await worker.scheduled(createScheduledController({ cron: ${cron} }), env)`

test('集成测试经 jobs 定时入口运行时，组内改动共用库数据的函数都须换掉', () => {
  // 心跳组的删号清理没换掉；别名常量、字面触发器都能认出
  assert.deepEqual(entry(scheduled('HEARTBEAT_CRON')), ['entry-unmocked:2:retryDeletionCleanup'])
  assert.deepEqual(entry(scheduled('METRICS_DAILY_CRON')), [
    'entry-unmocked:2:purgeDeletedPersonalWorkspaceShareCards',
    'entry-unmocked:2:cleanupExpiredWorkspaces',
    'entry-unmocked:2:purgeDeletedUserAiContent',
  ])
  // 十分钟组：计费任务按触发器展开，jobs 内部任务在集成测试里不许经入口运行
  assert.deepEqual(entry(scheduled("'*/10 * * * *'")), [
    'entry-unmocked:2:runHoldSweep',
    'runner-local-job:2:delivery_recovery',
    'entry-unmocked:2:runPendingCaptures',
    'entry-unmocked:2:cleanupFiles',
  ])
  // reduced 档的合并触发器 = 心跳组 + 十分钟组；runJobsSchedule 同样检查
  assert.equal(entry("await runJobsSchedule('*/30 * * * *', new Date(), env)").length, 5)
  // 未登记的核心任务报错，要求登记
  assert.deepEqual(entry(scheduled('BILLING_DAILY_CRON')), [
    'entry-unmocked:2:runCreditReconciliation',
    'entry-unknown-job:2:new-cleanup',
  ])
  // 不在任何组里的触发器会被入口拒绝，不跑任务
  assert.deepEqual(entry(scheduled("'0 0 * * *'")), [])
})

test('定时入口：先存控制器再调用同样检查；不是 jobs 入口的 scheduled 不算', () => {
  assert.deepEqual(
    entry(
      'const controller = createScheduledController({',
      '  scheduledTime: new Date(),',
      '  cron: HEARTBEAT_CRON,',
      '})',
      'await worker.scheduled(controller, env)',
    ),
    ['entry-unmocked:6:retryDeletionCleanup'],
  )
  // 同名变量在多个用例里各定义一次：按调用前最近的定义（这里是不在任何组里的触发器）
  assert.deepEqual(
    entry(
      'const controller = createScheduledController({ cron: HEARTBEAT_CRON })',
      'await worker.scheduled(controller, env)',
      "const controller = createScheduledController({ cron: '0 0 * * *' })",
      'await worker.scheduled(controller, env)',
    ),
    ['entry-unmocked:3:retryDeletionCleanup'],
  )
  // 控制器变量认不出触发器时按全部任务组核对
  assert.ok(entry('await worker.scheduled(makeController(), env)').length > 5)
  // 别的对象的 scheduled（没有从 jobs 入口导入）不检查
  assert.deepEqual(
    findScopeProblems(scheduled('HEARTBEAT_CRON'), {
      path: 'apps/jobs/test/x.test.ts',
      jobs: JOBS,
      schedule: SCHEDULE,
    }),
    [],
  )
})

test('定时入口：只认对真实导入模块的替身，原样透传、只写注释、无关模块同名替身都不算', () => {
  const wrapped = [
    "vi.mock('@xuanxue/auth', async (original) => {",
    '  const actual = await original()',
    '  return {',
    '    ...actual,',
    '    retryDeletionCleanup: (db, kv, options) =>',
    '      actual.retryDeletionCleanup(db, kv, { ...options, manifestIds: ids }),',
    '  }',
    '})',
  ]
  assert.deepEqual(entry(...wrapped, scheduled('HEARTBEAT_CRON')), [])
  assert.deepEqual(
    entry(
      "vi.mock('@xuanxue/auth', async (original) => {",
      '  const actual = await original()',
      '  return { ...actual, retryDeletionCleanup: actual.retryDeletionCleanup }',
      '})',
      "// vi.mock('@xuanxue/auth', () => ({ retryDeletionCleanup: vi.fn() }))",
      scheduled('HEARTBEAT_CRON'),
    ),
    ['entry-unmocked:7:retryDeletionCleanup'],
  )
  // 生产代码从 @xuanxue/auth 导入；在 @xuanxue/db 里写同名替身不起作用
  assert.deepEqual(
    entry(
      "vi.mock('@xuanxue/db', () => ({ retryDeletionCleanup: vi.fn() }))",
      scheduled('HEARTBEAT_CRON'),
    ),
    ['entry-unmocked:3:retryDeletionCleanup'],
  )
  // 计费任务同理：须替换 @xuanxue/billing
  assert.deepEqual(
    runner(
      INTEGRATION,
      "vi.mock('@xuanxue/credits', () => ({ runPendingCaptures: vi.fn() }))",
      "const jobs = BILLING_JOBS.filter((job) => job.id === 'pending_captures')",
      'await runBillingJobGroup(jobs, env, features)',
    ),
    ['runner-unmocked:3:runPendingCaptures'],
  )
  assert.deepEqual(
    entry(
      '// cleanup-scope: unscoped-ok 去掉了数据库绑定，入口先返回',
      scheduled('HEARTBEAT_CRON'),
    ),
    [],
  )
  assert.deepEqual(
    findScopeProblems([ENTRY_IMPORT, scheduled('HEARTBEAT_CRON')].join('\n'), {
      path: 'apps/jobs/test/x.unit.test.ts',
      jobs: JOBS,
      schedule: SCHEDULE,
    }),
    [],
  )
})

test('字符串里写的入口调用不算调用', () => {
  assert.deepEqual(
    entry(
      "const doc = 'await worker.scheduled(createScheduledController({ cron: HEARTBEAT_CRON }), env)'",
      'const tpl = `runJobsSchedule(HEARTBEAT_CRON, now, env)`',
    ),
    [],
  )
  assert.deepEqual(
    runner(INTEGRATION, "const hint = 'runBillingSchedule(BILLING_RETRY_CRON, env)'"),
    [],
  )
})

test('报错写明要替换的模块', () => {
  const [problem] = findScopeProblems([ENTRY_IMPORT, scheduled('HEARTBEAT_CRON')].join('\n'), {
    path: 'apps/jobs/test/x.test.ts',
    jobs: JOBS,
    schedule: SCHEDULE,
  })
  assert.equal(problem?.module, '@xuanxue/auth')
  assert.equal(
    findScopeProblems(
      "const jobs = BILLING_JOBS.filter((job) => job.id === 'pending_captures')\nawait runBillingJobGroup(jobs, env, f)",
      { path: INTEGRATION, jobs: JOBS, schedule: SCHEDULE },
    )[0]?.module,
    '@xuanxue/billing',
  )
})

test('从 jobs 源码读出触发器常量与核心任务组', () => {
  const sources = [
    'apps/jobs/src/bulk-job-registry.ts',
    'apps/jobs/src/handlers.ts',
    'apps/jobs/src/billing.ts',
    'apps/jobs/src/cron/heartbeat.ts',
    'apps/jobs/src/cron/workspace-cleanup.ts',
    'apps/jobs/src/cron/metrics-daily.ts',
    'apps/jobs/src/cron/paypal-unrecorded.ts',
    'apps/jobs/src/cron/deletion-cleanup.ts',
    'apps/jobs/src/cron/files-cleanup.ts',
    'apps/jobs/src/cron/admin-confirmations-cleanup.ts',
    'apps/jobs/src/cron/ai-prompts-cleanup.ts',
  ].map((path) => readFileSync(join(ROOT, path), 'utf8'))
  const schedule = parseJobsSchedule(sources)
  assert.equal(schedule.constants.METRICS_DAILY_CRON, '0 3 * * *')
  assert.deepEqual(schedule.groups['*/10 * * * *'], ['billing', 'files-cleanup'])
  assert.deepEqual(schedule.merged['*/30 * * * *'], ['*/5 * * * *', '*/10 * * * *'])
  // 每个登记的数据函数都能找到导入它的包
  for (const fns of Object.values(CORE_JOB_DATA_FUNCTIONS))
    for (const fn of fns ?? []) assert.ok(schedule.modules[fn], fn)
})

test('仓库当前两个方向都没有问题', () => {
  assert.deepEqual(checkCleanupScope(), [])
})
