#!/usr/bin/env node
// Nightly 结构与合并前冒烟上限检查（docs/ci.md §8）：一个套件超时曾拖垮同 job 的其他套件，且超时取消时报告与 trace 都没上传。
// 规则：每个 job 有 timeout-minutes；一个 job 里最多一条 Playwright 命令（多个套件用矩阵各开一个 job）；
// 跑 Playwright 的步骤有自己的 timeout-minutes，命令（或矩阵 command）带 --global-timeout，比 job 上限早停、
// 留出上传时间；跑 Playwright 的 job 必须有上传报告的步骤，且用 `failure() || cancelled()`；
// notify-failure 的 needs 包含全部其他 job。
// nightly.yml 只做文本检查，依赖它的两空格缩进写法；矩阵项按列表项读取，不依赖键的顺序。
// ci.yml 的冒烟 job 按 YAML 语义解析：换一种写法（行内映射、锚点、引号）也要核对得准。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { isMain } from './lib/is-main.mjs'

const FILE = join(import.meta.dirname, '..', '.github', 'workflows', 'nightly.yml')
const CI_FILE = join(import.meta.dirname, '..', '.github', 'workflows', 'ci.yml')
const SMOKE_CONFIG = join(import.meta.dirname, '..', 'apps', 'web', 'playwright.smoke.config.ts')
/** 直接执行的 Playwright 步骤（矩阵的 command 条目各是一个 job，不算在同一 job 里） */
const PLAYWRIGHT = /^\s*(?:- )?run: .*\b(?:playwright test|test:e2e)\b/gm
/** 跑 Playwright 的步骤：直接写命令，或执行矩阵的 command */
const PLAYWRIGHT_STEP = /run: (?:.*\b(?:playwright test|test:e2e)\b|\$\{\{ matrix\.command \}\})/

/** 按两空格缩进的 job 键切分 jobs 区块 */
export function jobsOf(text) {
  const body = text.slice(text.indexOf('\njobs:\n') + 7)
  const jobs = {}
  let current
  for (const line of body.split('\n')) {
    const key = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line)?.[1]
    if (key) {
      current = key
      jobs[key] = []
    } else if (current) jobs[current].push(line)
  }
  return Object.fromEntries(Object.entries(jobs).map(([name, lines]) => [name, lines.join('\n')]))
}

/** 上限顺序：0 < Playwright --global-timeout < 测试步骤 timeout-minutes < job timeout-minutes（单位换算成分钟） */
function limitProblem(label, job, step, globalMs) {
  const missing = [
    [job, 'job 的 timeout-minutes'],
    [step, '测试步骤的 timeout-minutes'],
    [globalMs, 'Playwright 的 --global-timeout'],
  ]
    .filter(([value]) => !(value > 0))
    .map(([, what]) => what)
  if (missing.length) return `${label}: 缺少 ${missing.join('、')}（要写成具体数值）`
  if (!(globalMs / 60000 < step && step < job))
    return `${label}: 上限顺序要是 Playwright（${globalMs / 60000} 分钟）< 测试步骤（${step}）< job（${job}），留出收尾与上传报告的时间`
  return null
}

const number = (pattern, text) => {
  const value = pattern.exec(text)?.[1]
  return value === undefined ? undefined : Number(value)
}
const globalTimeout = (text) => number(/--global-timeout[= ](\d+)/, text)

/**
 * 矩阵 include 的各项：按列表项（`- ` 开头）切分，每项读成 { 键: 值 }，不依赖键的先后顺序。
 */
export function matrixEntries(body) {
  const block = /\n( +)include:\n([\s\S]*?)(?=\n {0,6}[A-Za-z_-]+:|$)/.exec(body)
  if (!block) return []
  const entries = []
  let entry
  for (const line of block[2].split('\n')) {
    const item = /^ +- ([A-Za-z_]+): (.*)$/.exec(line)
    const field = /^ +([A-Za-z_]+): (.*)$/.exec(line)
    if (item) {
      entry = { [item[1]]: item[2].trim() }
      entries.push(entry)
    } else if (entry && field) entry[field[1]] = field[2].trim()
  }
  return entries
}

/** `timeout-minutes` 的实际值：写死的数字，或 `${{ matrix.<键> }}` 取该矩阵项的值 */
function minutes(raw, entry) {
  if (raw === undefined) return undefined
  const key = /^\$\{\{ matrix\.([A-Za-z_]+) \}\}$/.exec(raw.trim())?.[1]
  const value = key ? entry?.[key] : raw
  return value !== undefined && /^\d+$/.test(value.trim()) ? Number(value) : undefined
}

/**
 * 逐个矩阵项与直接执行的 Playwright 步骤核对三层上限的实际值：job 与步骤实际使用的 `timeout-minutes`
 * （常量或矩阵值）、命令里的 --global-timeout。
 */
function limitProblems(name, body, playwrightSteps) {
  const problems = []
  const jobRaw = /^ {4}timeout-minutes: (.+)$/m.exec(body)?.[1]
  for (const step of playwrightSteps) {
    const stepRaw = /^ {8}timeout-minutes: (.+)$/m.exec(step)?.[1]
    if (step.includes('matrix.command')) {
      const entries = matrixEntries(body)
      if (!entries.length) problems.push(`${name}: 执行 matrix.command 但没有矩阵项`)
      for (const entry of entries) {
        const problem = limitProblem(
          `${name} (${entry.suite ?? '?'})`,
          minutes(jobRaw, entry),
          minutes(stepRaw, entry),
          globalTimeout(entry.command ?? ''),
        )
        if (problem) problems.push(problem)
      }
    } else {
      const problem = limitProblem(name, minutes(jobRaw), minutes(stepRaw), globalTimeout(step))
      if (problem) problems.push(problem)
    }
  }
  return problems
}

/**
 * 全量端到端按 `--shard=<i>/<n>` 分片（suite 名 full-<i>）：每片都要带分片参数，分母一致且等于片数，
 * 编号 1..n 各出现一次。否则两片可能跑同一半（漏掉另一半），或某片退回整套、重现时限风险（Nightly #448）。
 */
function shardProblems(name, body) {
  const full = matrixEntries(body).filter((entry) => /^full(-\d+)?$/.test(entry.suite ?? ''))
  if (full.length <= 1) return []
  const problems = []
  const shards = []
  for (const entry of full) {
    const match = /--shard[= ](\d+)\/(\d+)/.exec(entry.command ?? '')
    if (!match) problems.push(`${name} (${entry.suite}): 全量分片的命令缺少 --shard=<编号>/<片数>`)
    else shards.push({ suite: entry.suite, index: Number(match[1]), total: Number(match[2]) })
  }
  const totals = new Set(shards.map((s) => s.total))
  if (totals.size > 1 || (totals.size === 1 && !totals.has(full.length)))
    problems.push(`${name}: 全量分片的片数要一致且等于矩阵里的 ${full.length} 片`)
  for (let index = 1; index <= full.length; index++) {
    const count = shards.filter((s) => s.index === index).length
    if (count !== 1)
      problems.push(
        `${name}: 全量分片编号 ${index}/${full.length} 出现 ${count} 次，每个编号必须恰好一次`,
      )
  }
  return problems
}

export function nightlyProblems(text) {
  const problems = []
  const jobs = jobsOf(text)
  for (const [name, body] of Object.entries(jobs)) {
    if (!/^ {4}timeout-minutes:/m.test(body))
      problems.push(`${name}: 缺少 timeout-minutes（时长上限写进 docs/ci.md §8 的表）`)
    const runs = (body.match(PLAYWRIGHT) ?? []).length
    if (runs > 1)
      problems.push(
        `${name}: 一个 job 里有 ${runs} 条 Playwright 命令；改成 e2e 矩阵的一个套件，各自一个 job 和时长上限`,
      )
    const steps = body.split(/\n {6}- /)
    const playwrightSteps = steps.filter((s) => PLAYWRIGHT_STEP.test(s))
    for (const step of playwrightSteps) {
      if (!/^ {8}timeout-minutes:/m.test(step))
        problems.push(
          `${name}: 跑 Playwright 的步骤要有自己的 timeout-minutes，比 job 上限早停、留出上传报告的时间`,
        )
      const command = step.includes('matrix.command') ? body : step
      const commands = command.match(/(?:run|command): .*\b(?:playwright test|test:e2e)\b.*/g) ?? []
      for (const line of commands)
        if (!/--global-timeout[= ]\d+/.test(line))
          problems.push(
            `${name}: Playwright 命令要带 --global-timeout，让它在步骤上限前自己停下并写完报告`,
          )
    }
    problems.push(...limitProblems(name, body, playwrightSteps))
    problems.push(...shardProblems(name, body))
    if (playwrightSteps.length && !steps.some((s) => s.includes('actions/upload-artifact')))
      problems.push(
        `${name}: 跑 Playwright 的 job 要有上传报告与 trace 的步骤（if: failure() || cancelled()）`,
      )
    for (const step of steps.filter((s) => s.includes('actions/upload-artifact')))
      if (!/if: failure\(\) \|\| cancelled\(\)/.test(step))
        problems.push(
          `${name}: 上传报告的步骤要用 \`if: failure() || cancelled()\`，超时取消时也上传`,
        )
  }
  const needs = /^ {4}needs: \[([^\]]*)\]/m.exec(jobs['notify-failure'] ?? '')?.[1]
  const listed = new Set((needs ?? '').split(',').map((s) => s.trim()))
  for (const name of Object.keys(jobs))
    if (name !== 'notify-failure' && !listed.has(name))
      problems.push(`notify-failure: needs 缺少 ${name}，它失败或超时不会开 issue`)
  return problems
}

/**
 * nightly 每周定时与同步模板后各触发一次，固定并发组默认只留一个排队运行，较早排队的会被替换（docs/ci.md §4）：
 * 并发组须 `queue: max` 且不取消进行中的运行。
 */
export function queueProblems(text) {
  const block = /\nconcurrency:\n((?: {2}.*\n)+)/.exec(text)?.[1] ?? ''
  const problems = []
  if (!/^ {2}queue: max\s*(?:#.*)?$/m.test(block))
    problems.push(
      'nightly.yml: 顶层 concurrency 要有 `queue: max`，否则同步模板后排队的那次会被后来的运行替换（docs/ci.md §4）',
    )
  if (!/^ {2}cancel-in-progress: false\s*$/m.test(block))
    problems.push(
      'nightly.yml: 顶层 concurrency 要 `cancel-in-progress: false`（queue: max 不能与取消同用）',
    )
  return problems
}

const SMOKE_IF = "needs.changes.outputs.mode == 'full'"
const SMOKE_COMMAND =
  'pnpm --filter @xuanxue/web test:e2e:smoke --project=${{ matrix.part }} --global-timeout='

/**
 * 合并前冒烟（ci.yml 的 e2e-smoke，docs/ci.md §3）分几份并行，每份都必须真的跑：
 * - 按实际值核对三层上限：命令的 --global-timeout < 「Run local e2e smoke」步骤的 timeout-minutes < job 的 timeout-minutes；
 * - 矩阵只有写死的 part，与 playwright.smoke.config.ts 的项目名完全一致。include、exclude、表达式会改变实际展开的份数，
 *   而总检查只看到整个 job 的一个结果，发现不了少了一份；
 * - job 的 if 只看 CI 模式，步骤不带 if（上传报告除外），不允许失败后继续：否则某一份可以什么都没跑就算通过；
 * - 命令按 part 选项目，报告名带 part；每个用例文件只写进一份（实际清单由 check-playwright-local.mjs 核对）。
 */
export function smokeProblems(ciText, smokeConfigText) {
  const job = parse(ciText, { merge: true })?.jobs?.['e2e-smoke']
  if (!job) return ['ci.yml: 缺少 e2e-smoke job']
  const problems = []
  const report = (text) => problems.push(`ci.yml e2e-smoke: ${text}`)
  const steps = job.steps ?? []
  const smoke = steps.filter((s) => s.name === 'Run local e2e smoke')
  if (smoke.length !== 1) report(`要恰好有一个「Run local e2e smoke」步骤，现在 ${smoke.length} 个`)
  const step = smoke[0] ?? {}
  const command = String(step.run ?? '').trim()
  const limit = limitProblem(
    'ci.yml e2e-smoke',
    job['timeout-minutes'],
    step['timeout-minutes'],
    globalTimeout(command),
  )
  if (limit) problems.push(limit)

  const { matrix, ...strategy } = job.strategy ?? {}
  const keys = matrix && typeof matrix === 'object' ? Object.keys(matrix) : []
  const parts = keys.includes('part') && Array.isArray(matrix.part) ? matrix.part.map(String) : []
  if (
    keys.length !== 1 ||
    keys[0] !== 'part' ||
    !parts.length ||
    parts.some((part) => part.includes('${{'))
  )
    report('矩阵只能有写死的 part 列表，不用 include、exclude、表达式或其他键，否则可能少跑一份')
  const projects = [...smokeConfigText.matchAll(/^\s*name: '([^']+)'/gm)].map((m) => m[1])
  const sorted = parts.toSorted()
  if (
    !projects.length ||
    projects.length !== parts.length ||
    projects.toSorted().some((name, i) => name !== sorted[i])
  )
    report(
      `矩阵 part（${parts.join('、') || '无'}）要与 playwright.smoke.config.ts 的项目名（${projects.join('、') || '无'}）各一一对应`,
    )
  if (strategy['fail-fast'] !== false) report('矩阵要写 fail-fast: false，一份失败时另一份照常跑完')

  if (job.if !== SMOKE_IF)
    report(`job 的 if 只能是 ${SMOKE_IF}，不能按 part 或其他条件跳过；现在是 ${job.if ?? '（无）'}`)
  if ([job, ...steps].some((item) => item['continue-on-error'] !== undefined))
    report('不能写 continue-on-error，失败要让总检查失败')
  const uploads = steps.filter((s) => String(s.uses ?? '').startsWith('actions/upload-artifact@'))
  for (const item of steps)
    if (item.if !== undefined && !uploads.includes(item))
      report(`步骤「${item.name ?? item.uses ?? item.run}」不能带 if，否则某一份可能没跑就算通过`)
  if (command !== `${SMOKE_COMMAND}${globalTimeout(command)}`)
    report(`冒烟命令只能是 ${SMOKE_COMMAND}<毫秒>，不加其他筛选或 || true`)
  if (uploads.length !== 1 || uploads[0].if !== 'failure()')
    report('要有一个 if: failure() 的上传报告步骤')
  if (!uploads.every((s) => String(s.with?.name ?? '').includes('${{ matrix.part }}')))
    report('报告名要带 ${{ matrix.part }}，否则两份报告重名、后一份上传失败')

  const files = [...smokeConfigText.matchAll(/^\s*'([^']+\.spec\.ts)',?$/gm)].map((m) => m[1])
  for (const file of new Set(files))
    if (files.filter((f) => f === file).length > 1)
      problems.push(`playwright.smoke.config.ts: ${file} 写了多次，每个文件只放进一份`)
  return problems
}

if (isMain(import.meta.url)) {
  const problems = [
    ...nightlyProblems(readFileSync(FILE, 'utf8')),
    ...queueProblems(readFileSync(FILE, 'utf8')),
    ...smokeProblems(readFileSync(CI_FILE, 'utf8'), readFileSync(SMOKE_CONFIG, 'utf8')),
  ]
  if (problems.length) {
    console.error(
      `Nightly 结构检查失败（docs/ci.md §8）：\n${problems.map((p) => `  - ${p}`).join('\n')}`,
    )
    process.exit(1)
  }
  console.log('Nightly 结构与合并前冒烟上限检查通过')
}
