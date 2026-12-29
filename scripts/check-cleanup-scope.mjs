#!/usr/bin/env node
// 测试中的全库清理调用必须限定范围（fix/ai-cleanup-test-isolation；cleanupFiles 与 retryDeletionCleanup、
// purgeDeletedUserAiContent、runHoldSweep 与 purgeDeletedPersonalWorkspaceShareCards 随后加入；
// billing 的 runCreditExpiration、runSubscriptionReconciliation、clearResolvedRefundContacts，
// 以及 runPendingCompensations、runAnnualGrants、runCreditReconciliation 随后加入；runPendingCaptures 与
// 经 runBillingSchedule / runBillingJobGroup 运行整组任务须 mock @xuanxue/billing 的规则随后加入；集成测试经 jobs
// 定时入口（worker.scheduled、runJobsSchedule）运行时组内改动数据的函数须换掉、activateCreditPackMappings 与
// 媒体孤立任务回收 runMediaOrphanReclaim、AI 引荐提问清理 cleanupAiPromptAnswers 最后加入）。
// 各包集成测试共用一个库，vitest 并行运行测试文件、turbo 并行运行多个包；不限范围的清理会处理
// 其他用例刚准备好的数据，让双方断言偶发失败（本地 9 个 worker 时约 20%，CI 3 个 worker 时罕见）。
// 本检查在 pnpm check 中静态扫描测试文件：下列函数的调用参数里必须字面出现对应的范围选项。
// 局限：只看调用处的参数文本，不追踪变量与展开（`fn(db, opts)` 会被拦下，请把选项写在调用处）；
// 确实无副作用的不限范围调用（如上限为 0 只为观察 SQL），在调用的上一行注明 `cleanup-scope: unscoped-ok <原因>`。
// 反向：非测试文件调用时不得传范围选项（只供测试），防止生产代码误用后漏清。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { isMain } from './lib/is-main.mjs'

const ROOT = resolve(import.meta.dirname, '..')

/** 需要限定范围的清理函数与其范围选项 */
export const SCOPED_CLEANUPS = [
  { name: 'cleanupExpiredWorkspaces', option: 'workspaceIds' },
  { name: 'cleanupFiles', option: 'workspaceIds' },
  { name: 'retryDeletionCleanup', option: 'manifestIds' },
  { name: 'purgeDeletedUserAiContent', option: 'userIds' },
  { name: 'runHoldSweep', option: 'workspaceIds' },
  { name: 'purgeDeletedPersonalWorkspaceShareCards', option: 'workspaceIds' },
  { name: 'runCreditExpiration', option: 'workspaceIds' },
  { name: 'runSubscriptionReconciliation', option: 'workspaceIds' },
  { name: 'clearResolvedRefundContacts', option: 'workspaceIds' },
  { name: 'runPendingCompensations', option: 'workspaceIds' },
  { name: 'runAnnualGrants', option: 'workspaceIds' },
  { name: 'runCreditReconciliation', option: 'workspaceIds' },
  { name: 'scanUnrecordedPayPalPayments', option: 'workspaceIds' },
  { name: 'runPendingCaptures', option: 'workspaceIds' },
  { name: 'activateCreditPackMappings', option: 'planIds' },
  { name: 'runMediaOrphanReclaim', option: 'workspaceIds' },
  { name: 'cleanupAiPromptAnswers', option: 'ids' },
]

/**
 * 运行整组计费任务的入口：任务在入口内部调用上表函数且不传范围（生产代码不得传），调用处看不出来。
 * 测试经它们运行任务时，实际会跑的每个任务都须在同一文件的 vi.mock('@xuanxue/billing') 里换掉
 * （替身，或包一层再带 workspaceIds 调真实函数；原样透传不算）。jobs 自己的任务（如 delivery_recovery
 * 的 recoverBillingDeliveries）mock 不到也传不了范围，只能在不接数据库的 *.unit.test 里经入口运行。
 * 会跑哪些任务：runBillingSchedule 按第一个参数里的触发器常量（不是常量时按全部任务）；
 * runBillingJobGroup 按文件里以字符串字面写出的任务 id。注释里的内容不算。
 */
export const BILLING_JOB_RUNNERS = ['runBillingSchedule', 'runBillingJobGroup']
const BILLING_PACKAGE = '@xuanxue/billing'
const BILLING_SOURCE = 'apps/jobs/src/billing.ts'

/** 从 BILLING_JOBS 读出每个任务的 id、触发器常量、运行的函数，以及该函数是否来自 @xuanxue/billing */
export function parseBillingJobs(source) {
  const start = source.indexOf('export const BILLING_JOBS')
  if (start < 0) throw new Error(`${BILLING_SOURCE} 里找不到 BILLING_JOBS`)
  const body = source.slice(start)
  const importClause = new RegExp(`import\\s*\\{([^}]*)\\}\\s*from\\s*'${BILLING_PACKAGE}'`).exec(
    source,
  )
  const imported = new Set(
    (importClause?.[1] ?? '').split(',').map((part) => part.replace(/^\s*type\s+/, '').trim()),
  )
  const ids = [...body.matchAll(/\bid:\s*'([a-z_]+)'/g)]
  return ids.map((match, index) => {
    const entry = body.slice(match.index, ids[index + 1]?.index ?? body.length)
    const fn = /\brun:\s*\(\w+\)\s*=>\s*(\w+)\(/.exec(entry)?.[1]
    const cron = /\bcron:\s*(\w+)/.exec(entry)?.[1]
    if (!fn || !cron) throw new Error(`${BILLING_SOURCE} 的任务 ${match[1]} 读不出 run 或 cron`)
    return { id: match[1], cron, fn, fromBilling: imported.has(fn) }
  })
}

/** 把注释换成等长空白（保留换行与位置），字符串与模板字面量原样保留 */
export function stripComments(text) {
  let out = ''
  let quote = null
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      out += ch
      if (ch === '\\') out += text[++i] ?? ''
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') {
        out += ' '
        i++
      }
      out += text[i] ?? ''
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      const stop = end < 0 ? text.length : end + 2
      out += text.slice(i, stop).replace(/[^\n]/g, ' ')
      i = stop - 1
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch
    out += ch
  }
  return out
}

/** 把字符串与模板字面量的内容换成等长空白（保留引号与位置）：只用来找调用，字符串里的文字不算调用 */
export function blankStrings(code) {
  let out = ''
  let quote = null
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]
    if (quote) {
      if (ch === '\\') {
        out += '  '
        i++
      } else if (ch === quote) {
        quote = null
        out += ch
      } else out += ch === '\n' ? '\n' : ' '
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch
    out += ch
  }
  return out
}

const VI_MOCK = /\bvi\.(?:do)?[mM]ock\(/g
/**
 * 本文件各个 vi.mock 工厂里真正换掉的函数名，按被替换的模块分开：属性或方法定义，值不是原样透传的引用。
 * 只有替换的是生产代码实际导入该函数的模块才算（无关模块里的同名替身不起作用）。
 */
function mockOverrides(code) {
  const byModule = new Map()
  for (const match of code.matchAll(VI_MOCK)) {
    const args = argumentText(code, match.index + match[0].length - 1)
    const specifier = /^\s*(['"])(.*?)\1/.exec(args)?.[2]
    if (!specifier) continue
    const names = byModule.get(specifier) ?? new Set()
    byModule.set(specifier, names)
    for (const [, name] of args.matchAll(/[{,]\s*(?:async\s+)?(\w+)\s*[:(]/g)) {
      const passthrough = new RegExp(
        `[{,]\\s*${name}\\s*:\\s*(?:vi\\.fn\\(\\s*)?(?:[\\w$]+\\.)*${name}\\s*\\)?\\s*[,}]`,
      )
      if (!passthrough.test(args)) names.add(name)
    }
  }
  return { has: (module, fn) => Boolean(byModule.get(module)?.has(fn)) }
}

/** 在去掉字符串内容的代码里找调用，返回匹配位置（定义处 function name( 不算） */
function callsOf(code, pattern) {
  const blanked = blankStrings(code)
  return [...blanked.matchAll(pattern)].filter(
    (match) => !/\bfunction\s+$/.test(blanked.slice(0, match.index)),
  )
}

let billingJobsCache
function billingJobs() {
  billingJobsCache ??= parseBillingJobs(readFileSync(join(ROOT, BILLING_SOURCE), 'utf8'))
  return billingJobsCache
}

/** 测试文件经计费入口运行任务时，逐个核对实际会跑的任务；返回 { name, line, reason, detail } */
function runnerProblems(text, { jobs, unitTest, lineOf, allowed }) {
  const code = stripComments(text)
  const problems = []
  const calls = BILLING_JOB_RUNNERS.flatMap((name) =>
    callsOf(code, new RegExp(`\\b${name}\\s*\\(`, 'g')).map((match) => ({ name, match })),
  )
  if (!calls.length) return problems
  const overrides = mockOverrides(code)
  const literalIds = new Set([...code.matchAll(/(['"])([a-z_]+)\1/g)].map((m) => m[2]))
  for (const { name, match } of calls) {
    const line = lineOf(match.index)
    const allow = allowed(line)
    if (allow === 'ok') continue
    if (allow === 'no-reason') {
      problems.push({ name, option: '', line, reason: 'allow-without-reason' })
      continue
    }
    let selected
    if (name === 'runBillingSchedule') {
      const cron = /^\s*(\w+)\s*,/.exec(argumentText(code, match.index + match[0].length - 1))?.[1]
      selected = jobs.some((job) => job.cron === cron)
        ? jobs.filter((job) => job.cron === cron)
        : jobs
    } else {
      selected = jobs.filter((job) => literalIds.has(job.id))
      if (!selected.length) {
        problems.push({ name, option: '', line, reason: 'runner-unknown-jobs' })
        continue
      }
    }
    for (const job of selected) {
      if (!job.fromBilling) {
        if (!unitTest)
          problems.push({ name, option: '', line, reason: 'runner-local-job', detail: job.id })
      } else if (!overrides.has(BILLING_PACKAGE, job.fn))
        problems.push({
          name,
          option: '',
          line,
          reason: 'runner-unmocked',
          detail: job.fn,
          module: BILLING_PACKAGE,
        })
    }
  }
  return problems
}

/**
 * jobs 的定时入口（worker.scheduled、runJobsSchedule）按触发器跑整组核心任务，组内清理都不传范围。
 * 集成测试经入口运行时，组内每个会改动共用库数据的函数都须在本文件的 vi.mock 里换掉（替身，或包一层
 * 再带范围调真实函数）。键为 bulk-job-registry.ts 的核心任务 id，billing 按触发器展开为 BILLING_JOBS。
 * 新增核心任务时在这里登记（未登记的任务 id 会报错）。单元测试（*.unit.test）不接数据库，不检查。
 */
export const CORE_JOB_DATA_FUNCTIONS = {
  'deletion-cleanup': ['retryDeletionCleanup'],
  heartbeat: [],
  billing: null,
  'files-cleanup': ['cleanupFiles'],
  'workspace-maintenance': [
    'purgeDeletedPersonalWorkspaceShareCards',
    'cleanupExpiredWorkspaces',
    'purgeDeletedUserAiContent',
  ],
  'admin-confirmations-cleanup': ['cleanupAdminPendingActions'],
  'ai-prompts-cleanup': ['cleanupAiPromptAnswers'],
  'metrics-daily': [],
  'operations-heartbeat': [],
  'paypal-unrecorded-scan': ['scanUnrecordedPayPalPayments'],
}
const JOBS_SOURCE = 'apps/jobs/src'

/** 读出触发器常量、核心任务组与 reduced 档的合并触发器 */
export function parseJobsSchedule(files) {
  const constants = {}
  const aliases = {}
  for (const text of files) {
    for (const [, name, value] of text.matchAll(/export const (\w+_CRON)\s*=\s*'([^']+)'/g))
      constants[name] = value
    for (const [, name, other] of text.matchAll(/export const (\w+_CRON)\s*=\s*(\w+_CRON)\b/g))
      aliases[name] = other
  }
  for (const [name, other] of Object.entries(aliases)) constants[name] ??= constants[other]
  const registry = files.find((text) => text.includes('export const CORE_TASK_GROUP_JOBS')) ?? ''
  const block = registry.slice(registry.indexOf('export const CORE_TASK_GROUP_JOBS'))
  const groups = {}
  for (const [, cron, list] of block
    .slice(0, block.indexOf('\n}'))
    .matchAll(/'([^']+)':\s*\[([^\]]*)\]/g))
    groups[cron] = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1])
  const handlers = files.find((text) => text.includes('export const CRON_TASK_GROUPS')) ?? ''
  const merged = {}
  for (const [, cron, list] of handlers.matchAll(/\[\s*'([^']+)'\s*,\s*\[([\w\s,]+)\]\s*\]/g))
    merged[cron] = list
      .split(',')
      .map((name) => constants[name.trim()])
      .filter(Boolean)
  if (!Object.keys(groups).length) throw new Error('读不出 CORE_TASK_GROUP_JOBS')
  // 函数由哪个包导入：测试须替换这个模块里的函数才起作用
  const modules = {}
  for (const text of files)
    for (const [, clause, specifier] of text.matchAll(
      /import\s*\{([^}]*)\}\s*from\s*'([^'.][^']*)'/g,
    ))
      for (const part of clause.split(',')) {
        const name = part
          .replace(/^\s*type\s+/, '')
          .split(/\s+as\s+/)[0]
          .trim()
        if (name) modules[name] ??= specifier
      }
  return { constants, groups, merged, modules }
}

function walkSources(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walkSources(path) : name.endsWith('.ts') ? [path] : []
  })
}
let scheduleCache
function jobsSchedule() {
  scheduleCache ??= parseJobsSchedule(
    walkSources(join(ROOT, JOBS_SOURCE)).map((path) => readFileSync(path, 'utf8')),
  )
  return scheduleCache
}

const ENTRY_CALL = /\b([\w$]+)\s*\.\s*scheduled\s*\(|\brunJobsSchedule\s*\(/g
const CRON_ARG = `('[^']*'|"[^"]*"|[\\w$.]+)`
/**
 * 集成测试经 jobs 定时入口运行时，逐个核对入口会跑的、会改动共用库数据的函数。
 * worker.scheduled 的接收者须是从 jobs 入口（src/index.ts）默认导入的对象；控制器可以直接写在调用里，
 * 也可以先存进变量再传入。
 */
function entryProblems(text, { jobs, schedule, lineOf, allowed }) {
  const code = stripComments(text)
  const problems = []
  const overrides = mockOverrides(code)
  const entries = new Set(
    [...code.matchAll(/\bimport\s+([\w$]+)\s+from\s*['"][^'"]*\bsrc\/index(?:\.ts)?['"]/g)].map(
      (m) => m[1],
    ),
  )
  // 同名控制器变量可能在多个用例里各定义一次：取调用之前最近的那个定义
  const definitions = callsOf(
    code,
    /\b(?:const|let|var)\s+([\w$]+)\s*=\s*createScheduledController\s*\(/g,
  ).map((match) => ({
    name: match[1],
    index: match.index,
    args: argumentText(code, match.index + match[0].length - 1),
  }))
  const controllerAt = (name, index) =>
    definitions.filter((d) => d.name === name && d.index < index).at(-1)?.args
  for (const match of callsOf(code, ENTRY_CALL)) {
    const args = argumentText(code, match.index + match[0].length - 1)
    const scheduled = match[1] !== undefined
    if (scheduled && !entries.has(match[1])) continue
    const name = scheduled ? `${match[1]}.scheduled` : 'runJobsSchedule'
    const line = lineOf(match.index)
    const allow = allowed(line)
    if (allow === 'ok') continue
    if (allow === 'no-reason') {
      problems.push({ name, option: '', line, reason: 'allow-without-reason' })
      continue
    }
    let token
    if (scheduled) {
      // 第一个参数：直接写的 createScheduledController(...)，或之前存好的控制器变量
      const first = /^\s*([\w$]+)\s*(\(|,|\))/.exec(args)
      const controllerArgs =
        first?.[1] === 'createScheduledController'
          ? argumentText(args, args.indexOf('(', first.index))
          : controllerAt(first?.[1], match.index)
      token = controllerArgs && new RegExp(`\\bcron\\s*:\\s*${CRON_ARG}`).exec(controllerArgs)?.[1]
    } else token = new RegExp(`^\\s*${CRON_ARG}`).exec(args)?.[1]
    const literal = /^(['"`])(.*)\1$/.exec(token ?? '')?.[2]
    const value = literal ?? schedule.constants[token]
    // 认不出的触发器按全部任务组核对；认得出但不在任何组里的触发器会被入口拒绝，不跑任务
    const crons =
      value === undefined
        ? [...new Set([...Object.keys(schedule.groups), ...Object.values(schedule.merged).flat()])]
        : (schedule.merged[value] ?? [value])
    for (const cron of crons) {
      for (const core of schedule.groups[cron] ?? []) {
        if (!(core in CORE_JOB_DATA_FUNCTIONS)) {
          problems.push({ name, option: '', line, reason: 'entry-unknown-job', detail: core })
          continue
        }
        const listed = CORE_JOB_DATA_FUNCTIONS[core]
        const touched = listed
          ? listed.map((fn) => ({ fn, module: schedule.modules[fn] }))
          : jobs
              .filter((job) => schedule.constants[job.cron] === cron)
              .map((job) => ({ ...job, module: BILLING_PACKAGE }))
        for (const job of touched) {
          if (job.fromBilling === false)
            problems.push({ name, option: '', line, reason: 'runner-local-job', detail: job.id })
          else if (!job.module)
            problems.push({
              name,
              option: '',
              line,
              reason: 'entry-unknown-module',
              detail: job.fn,
            })
          else if (!overrides.has(job.module, job.fn))
            problems.push({
              name,
              option: '',
              line,
              reason: 'entry-unmocked',
              detail: job.fn,
              module: job.module,
            })
        }
      }
    }
  }
  return problems
}

const SCAN_DIRS = ['apps', 'packages', 'plugins']
const SKIP_DIRS = new Set(['node_modules', 'dist', '.wrangler', '.output', '.turbo'])
const ALLOW = 'cleanup-scope: unscoped-ok'

function walk(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return SKIP_DIRS.has(name) ? [] : walk(path)
    return /\.(m|c)?[jt]sx?$/.test(name) ? [path] : []
  })
}

/** 由单独 vitest 配置运行、文件名不带 .test 的位置：src/node 目录下，或文件名以 .node.ts 等结尾 */
const VITEST_RUNNER_PATH = /(^|[/\\])src[/\\]node[/\\]|\.node\.[cm]?[jt]sx?$/
/** `import … from 'vitest'`；子句不跨越引号与分号，多行具名导入也能匹配 */
const VITEST_IMPORT = /\bimport\s+(type\s+)?([^'";]*?)\s*from\s*['"]vitest['"]/g

/** 是否从 vitest 做值导入：`import type …` 与只含 `type X` 的具名导入只导入类型，不算 */
export function importsVitestValue(text) {
  for (const [, typeOnly, clause] of text.matchAll(VITEST_IMPORT)) {
    if (typeOnly) continue
    const named = /^\{([^}]*)\}$/.exec(clause.trim())
    const specifiers = named?.[1]
      ?.split(',')
      .map((specifier) => specifier.trim())
      .filter(Boolean)
    if (specifiers?.length && specifiers.every((specifier) => /^type\s/.test(specifier))) continue
    return true
  }
  return false
}

/**
 * 测试文件：*.test / *.spec / *.probe，位于 test、e2e、probe 目录下；或位于 src/node 下、文件名以
 * .node.ts 结尾且从 vitest 做值导入（如 apps/web/src/node/*.node.ts 由单独的 vitest 配置运行）。
 * 后一条限定路径并排除只导入类型的文件，避免生产文件只导入 vitest 类型就绕过反向规则。
 */
export function isTestFile(path, text = '') {
  return (
    /\.(test|spec|probe)\.[cm]?[jt]sx?$/.test(path) ||
    /(^|[/\\])(test|tests|e2e|probe)[/\\]/.test(path) ||
    (VITEST_RUNNER_PATH.test(path) && importsVitestValue(text))
  )
}

/** 从 `(` 之后开始取到配对的 `)`，跳过字符串与模板字面量中的括号 */
function argumentText(text, open) {
  let depth = 0
  let quote = null
  for (let i = open; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch
    else if (ch === '(') depth++
    else if (ch === ')' && --depth === 0) return text.slice(open + 1, i)
  }
  return text.slice(open + 1)
}

/** 豁免注释必须带非空原因：`cleanup-scope: unscoped-ok <原因>` */
const ALLOW_WITH_REASON = /cleanup-scope: unscoped-ok\s+\S/

/**
 * 测试文件（test=true）：调用须字面传入范围选项且不能是 undefined；不允许脱离调用括号的引用
 * （赋值给变量、作为对象属性值、.call/.apply/.bind），否则调用处无法检查。
 * 非测试文件（test=false）：范围选项只供测试，生产代码传入即报错。
 * 返回 { name, option, line, reason }，reason 为 alias / unscoped / undefined-scope / reference /
 * allow-without-reason / production-scope。
 */
export function findScopeProblems(
  text,
  { test = true, path = '', jobs = billingJobs(), schedule = jobsSchedule() } = {},
) {
  const lines = text.split('\n')
  const lineOf = (index) => text.slice(0, index).split('\n').length
  const problems = []
  const allowed = (line) => {
    const marker = [lines[line - 2] ?? '', lines[line - 1] ?? ''].find((l) => l.includes(ALLOW))
    return !marker ? 'missing' : ALLOW_WITH_REASON.test(marker) ? 'ok' : 'no-reason'
  }
  const unitTest = /\.unit\.test\.[cm]?[jt]sx?$/.test(path)
  if (test) problems.push(...runnerProblems(text, { jobs, unitTest, lineOf, allowed }))
  if (test && !unitTest) problems.push(...entryProblems(text, { jobs, schedule, lineOf, allowed }))
  for (const { name, option } of SCOPED_CLEANUPS) {
    const push = (line, reason) => problems.push({ name, option, line, reason })
    if (test) {
      // 改名导入会绕过按名称的扫描，直接拒绝
      if (new RegExp(`\\b${name}\\s+as\\s+\\w`).test(text)) push(0, 'alias')
      // 脱离调用括号的引用：.call/.apply/.bind、赋值（排除 == / === / =>）、对象属性值
      const reference = new RegExp(
        `\\b${name}\\s*\\.\\s*(?:call|apply|bind)\\b|(?<![=!<>])=\\s*${name}\\b(?!\\s*\\()|[^?\\s]\\s*:\\s*${name}\\b(?!\\s*\\()`,
        'g',
      )
      for (const match of text.matchAll(reference)) push(lineOf(match.index), 'reference')
    }
    const call = new RegExp(`\\b${name}\\s*\\(`, 'g')
    for (const match of text.matchAll(call)) {
      const before = text.slice(0, match.index)
      if (/\bfunction\s+$/.test(before)) continue
      const line = lineOf(match.index)
      const args = argumentText(text, match.index + match[0].length - 1)
      const scoped = new RegExp(`\\b${option}\\b`).test(args)
      if (!test) {
        if (scoped) push(line, 'production-scope')
        continue
      }
      if (scoped) {
        if (new RegExp(`\\b${option}\\s*:\\s*(?:undefined|void\\s+0)\\b`).test(args))
          push(line, 'undefined-scope')
        continue
      }
      const allow = allowed(line)
      if (allow === 'missing') push(line, 'unscoped')
      else if (allow === 'no-reason') push(line, 'allow-without-reason')
    }
  }
  return problems
}

export function checkCleanupScope(root = ROOT) {
  const problems = []
  for (const dir of SCAN_DIRS) {
    for (const path of walk(join(root, dir))) {
      const file = relative(root, path)
      const text = readFileSync(path, 'utf8')
      if (
        ![
          ...SCOPED_CLEANUPS.map(({ name }) => name),
          ...BILLING_JOB_RUNNERS,
          'createScheduledController',
          'runJobsSchedule',
        ].some((name) => text.includes(name))
      )
        continue
      for (const problem of findScopeProblems(text, { test: isTestFile(file, text), path: file }))
        problems.push({ file, ...problem })
    }
  }
  return problems
}

const MESSAGES = {
  alias: (p) => `测试中不要改名导入 ${p.name}，否则无法检查范围`,
  unscoped: (p) =>
    `测试中调用 ${p.name} 须传 ${p.option}，只处理本用例的数据（或在上一行注明 ${ALLOW} <原因>）`,
  'undefined-scope': (p) => `${p.option} 不能是 undefined，否则等于不限范围`,
  reference: (p) => `测试中只能直接调用 ${p.name}，不要赋值、作为属性值或经 call/apply/bind 调用`,
  'allow-without-reason': () => `${ALLOW} 后面须写明原因`,
  'production-scope': (p) => `${p.option} 只供测试收窄范围，生产代码调用 ${p.name} 不得传入`,
  'runner-unmocked': (p) =>
    `测试经 ${p.name} 运行的计费任务会调用 ${p.detail}，须在本文件 vi.mock('${p.module}') 里换掉它：` +
    `换成替身，或包一层再带 workspaceIds 调真实函数（原样透传、只写在注释里、在别的模块里写同名替身都不算）；` +
    `能只跑被测任务时用 runBillingJobGroup（或在上一行注明 ${ALLOW} <原因>）`,
  'runner-local-job': (p) =>
    `测试经 ${p.name} 运行的任务 ${p.detail} 在 jobs 内部实现，mock 不到也传不了范围，会处理共用测试库里别的用例的数据：` +
    `只在不接数据库的 *.unit.test 里经入口运行，集成测试用 runBillingJobGroup 只选被测任务`,
  'entry-unmocked': (p) =>
    `集成测试经 jobs 定时入口（${p.name}）运行的任务会调用 ${p.detail}，入口不传范围，会处理共用测试库里别的用例的数据：` +
    `在本文件 vi.mock('${p.module}') 里换掉它（替身，或包一层再带范围调真实函数；原样透传、在别的模块里写同名替身都不算），` +
    `或不经入口直接带范围调用被测函数（或在上一行注明 ${ALLOW} <原因>）`,
  'entry-unknown-module': (p) =>
    `CORE_JOB_DATA_FUNCTIONS 登记的 ${p.detail} 在 jobs 源码里找不到从哪个包导入：核对函数名是否写对`,
  'entry-unknown-job': (p) =>
    `核心任务 ${p.detail} 没有登记在 scripts/check-cleanup-scope.mjs 的 CORE_JOB_DATA_FUNCTIONS：写明它会改动共用库数据的函数（没有就写 []）`,
  'runner-unknown-jobs': (p) =>
    `测试调用 ${p.name} 时看不出跑哪些任务：在本文件按字符串写出任务 id（如 job.id === 'pending_captures'）`,
}

if (isMain(import.meta.url)) {
  const problems = checkCleanupScope()
  if (problems.length) {
    for (const p of problems) console.error(`${p.file}:${p.line}: ${MESSAGES[p.reason](p)}`)
    process.exit(1)
  }
  console.log('check-cleanup-scope: ok')
}
