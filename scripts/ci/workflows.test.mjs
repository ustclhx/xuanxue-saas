// workflow 守卫（docs/ci.md §4、§5、§8、§9）：公开仓库不得把任务派到自建执行机，
// 「可以合并」标签字面量与 plan.mjs 一致，Node 目标与 Selfhost 两项只在规则允许时运行，
// 部署排队不丢运行，路径过滤覆盖任务直接读取的文件。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { stagingPresence } from '../production/staging-presence.mjs'
import { IMAGE_PATHS_WORKFLOW, matchesPaths, NODE_JOBS, READY_LABEL } from './plan.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const WORKFLOWS = join(ROOT, '.github/workflows')
const read = (path) => readFileSync(join(ROOT, path), 'utf8')
const workflowFiles = readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name))
const workflow = (name) => read(`.github/workflows/${name}`)

/** on: 下的顶层触发名 */
function triggers(text) {
  const block = /^on:\n((?:(?: {2}.*)?\n)+)/m.exec(text)?.[1] ?? ''
  return [...block.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1])
}

test('公开仓库的 workflow 不用 pull_request_target，也不把任务派到自建执行机', () => {
  for (const name of workflowFiles) {
    const text = workflow(name)
    assert.doesNotMatch(
      text,
      /pull_request_target/,
      `${name}：不使用 pull_request_target（docs/ci.md §8）`,
    )
    for (const line of text.split('\n').filter((l) => /^\s*runs-on:/.test(l))) {
      assert.doesNotMatch(
        line,
        /self-hosted|xuanxue-e2e|macOS/,
        `${name}：${line.trim()}——公开仓库不注册自建执行机，Mac 只在私有仓库里调用可复用 workflow（docs/ci.md §8）`,
      )
      if (/inputs\./.test(line))
        assert.deepEqual(
          triggers(text),
          ['workflow_call'],
          `${name}：runs-on 来自 inputs 时只能是纯可复用 workflow，避免公开仓库的触发选到自建执行机`,
        )
    }
  }
})

test('可复用 e2e workflow 在自建执行机上先核对触发方式与 main，再运行检出的代码', () => {
  const reusable = workflowFiles.filter((name) =>
    /runs-on: \$\{\{ fromJSON\(inputs\./.test(workflow(name)),
  )
  // 本项目不用可复用 e2e workflow（夜间 e2e 在 nightly.yml 的矩阵里，模板 0.17.0 同步时删除），有就照常核对
  for (const name of reusable) {
    const text = workflow(name)
    const refuse = text.indexOf('Refuse untrusted trigger on self-hosted runner')
    const checkout = text.indexOf('uses: actions/checkout@')
    const onMain = text.indexOf('Require a commit already on main')
    const firstLocal = text.indexOf('uses: ./')
    assert.ok(refuse !== -1 && refuse < checkout, `${name}：检出前要拒绝手动以外的触发`)
    assert.ok(
      onMain !== -1 && onMain < firstLocal,
      `${name}：运行本地 action 前要核对提交在 main 上`,
    )
    assert.doesNotMatch(text, /secrets[.:]/, `${name}：不读取 secrets`)
  }
})

const LABEL_GATED = ['ci.yml', 'selfhost-images.yml', 'selfhost-features.yml']

test('标签字面量与 plan.mjs 的 READY_LABEL 一致', () => {
  for (const name of LABEL_GATED) {
    if (!existsSync(join(WORKFLOWS, name))) continue
    const text = workflow(name)
    const labels = [
      ...text.matchAll(/github\.event\.label\.name [!=]= '([^']*)'/g),
      ...text.matchAll(/contains\(github\.event\.pull_request\.labels\.\*\.name, '([^']*)'\)/g),
    ].map((m) => m[1])
    assert.ok(labels.length >= 3, name)
    for (const label of labels) assert.equal(label, READY_LABEL, `改标签名时同步 ${name}`)
  }
})

/** 顶层 job 的块文本 */
function jobBlock(text, id) {
  return new RegExp(`^ {2}${id}:\\n((?: {4}.*\\n|\\n)+)`, 'm').exec(text)?.[1] ?? ''
}

/** ci.yml 实际有哪些 Node 目标 job，与 changes 作业 plan 步骤声明的 CI_NODE_JOBS（按 YAML 语义解析，锚点、注释、引号都按规范） */
function nodeJobsOf(text) {
  const jobs = parse(text, { merge: true })?.jobs
  assert.ok(jobs && typeof jobs === 'object' && !Array.isArray(jobs), 'ci.yml 要有 jobs 映射')
  const plan = jobs.changes?.steps?.find((step) => step?.id === 'plan')
  return {
    actual: NODE_JOBS.filter((id) => Object.hasOwn(jobs, id)),
    declared: plan?.env?.CI_NODE_JOBS,
  }
}

/** 声明只与实际存在的 Node 目标 job 比较；不一致时报错直接给出应写的值 */
function assertNodeJobsDeclared(text) {
  const { actual, declared } = nodeJobsOf(text)
  const expected = actual.length ? actual.join(' ') : "''"
  const fix = `ci.yml：changes 作业 plan 步骤的 env 应写 CI_NODE_JOBS: ${expected}（按 ci.yml 实际存在的 Node 目标作业；声明不对时 plan.mjs 的 node 输出与说明会错）`
  assert.equal(typeof declared, 'string', fix)
  assert.deepEqual(
    declared
      .split(/[\s,]+/)
      .filter(Boolean)
      .sort(),
    [...actual].sort(),
    fix,
  )
  return actual
}

/** Node 目标的运行规则：只检查 ci.yml 里实际存在的 Node 目标作业（衍生项目可以全部删掉） */
function assertNodeJobRules(text) {
  const actual = assertNodeJobsDeclared(text)
  assert.match(jobBlock(text, 'changes'), /node: \$\{\{ steps\.plan\.outputs\.node \}\}/)
  // 有 Node 目标时，带标签的 PR 要用根依赖 yaml 解析路径表，changes 必须在这类运行里装依赖
  if (actual.length > 0)
    assert.match(
      jobBlock(text, 'changes'),
      /- if: github\.event_name == 'pull_request' && contains\(github\.event\.pull_request\.labels\.\*\.name, '[^']+'\)\n {8}uses: \.\/\.github\/actions\/setup-workspace/,
      'changes：带「可以合并」的 PR 要装依赖（plan.mjs 用 yaml 解析 Selfhost images 路径表）',
    )
  for (const id of actual)
    assert.match(
      jobBlock(text, id),
      /^ {4}if: needs\.changes\.outputs\.node == 'true'$/m,
      `${id}：何时运行由 plan.mjs 的 node 输出决定（docs/ci.md §2）`,
    )
  const tested = jobBlock(text, 'tested')
  for (const id of actual)
    assert.match(tested, new RegExp(`needs: \\[.*\\b${id}\\b`), `tested：要等 ${id}`)
  assert.match(
    tested,
    /!failure\(\) && !cancelled\(\) && needs\.changes\.outputs\.mode == 'full'/,
    'tested：Node 目标按规则跳过时仍要记录被测树，不能用默认的 success()',
  )
  return actual
}

/** 删掉指定的 Node 目标作业及其在 needs 里的引用（由仓库 ci.yml 得到衍生项目形态） */
function withoutJobs(text, ids) {
  let out = text
  for (const id of ids) {
    out = out.replace(new RegExp(`^ {2}${id}:\\n(?: {4}.*\\n|\\n)+`, 'm'), '')
    out = out.replace(new RegExp(`, ${id}\\b`, 'g'), '')
  }
  return out
}

test('ci.yml 的 Node 目标按 plan 的 node 输出运行，tested 不因它们跳过而跳过', () => {
  const text = workflow('ci.yml')
  assert.ok(text.includes('jobs:'), '读到的 ci.yml 不能为空')
  assertNodeJobRules(text)
  assert.equal(IMAGE_PATHS_WORKFLOW, '.github/workflows/selfhost-images.yml')
})

test('ci.yml 总检查：整套检查里任一 job 失败、取消或被跳过都判失败，其他模式按规则跳过的不算', () => {
  const { jobs } = parse(workflow('ci.yml'), { merge: true })
  const others = Object.keys(jobs).filter((id) => id !== 'result')
  assert.deepEqual([...jobs.result.needs].sort(), others.sort(), 'result 要等全部 job')
  assert.equal(jobs.result.if, 'always()')
  const [step] = jobs.result.steps
  assert.equal(step.env.NEEDS, '${{ toJSON(needs) }}')
  const run = (mode, overrides = {}, label = '', node = 'false') => {
    const needs = Object.fromEntries(
      others.map((id) => [id, { result: overrides[id] ?? 'success', outputs: {} }]),
    )
    needs.changes.outputs = { mode, node }
    if (overrides['node-web']) needs['node-web'] = { result: overrides['node-web'], outputs: {} }
    return spawnSync('bash', ['-e', '-c', step.run], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        MODE: mode,
        NEEDS: JSON.stringify(needs),
        IGNORED_LABEL: label,
        GITHUB_STEP_SUMMARY: '/dev/null',
      },
    })
  }
  const passes = (...args) => {
    const result = run(...args)
    assert.equal(result.status, 0, `${JSON.stringify(args)}：${result.stdout}${result.stderr}`)
  }
  passes('full')
  for (const id of others)
    for (const outcome of ['failure', 'cancelled', 'skipped']) {
      if (outcome === 'skipped' && NODE_JOBS.includes(id)) continue // 见下方 node-web
      const result = run('full', { [id]: outcome })
      assert.equal(result.status, 1, `full 模式 ${id}=${outcome} 要判失败`)
      assert.match(result.stdout, new RegExp(`::error::.*${id}=${outcome}`))
    }
  const skipped = (ids) => Object.fromEntries(ids.map((id) => [id, 'skipped']))
  passes('fast', skipped(['test-web-without-plugins', 'e2e-smoke', 'tested']))
  passes(
    'docs',
    skipped([
      'build',
      'test-packages',
      'test-web',
      'test-web-without-plugins',
      'e2e-smoke',
      'tested',
    ]),
  )
  passes('reuse', skipped(others.filter((id) => id !== 'changes')))
  // Node 目标：plan 说要跑（node=true）却被跳过，任何模式都判失败；没要求跑时跳过不算
  for (const mode of ['full', 'docs', 'reuse']) {
    passes(mode, { 'node-web': 'skipped' }, '', 'false')
    assert.equal(run(mode, { 'node-web': 'skipped' }, '', 'true').status, 1, `${mode} node=true`)
  }
  assert.equal(run('fast', { lint: 'failure' }).status, 1)
  assert.equal(run('', skipped(others)).status, 1, '没算出模式要判失败')
  passes('', skipped(others), '其他标签')
})

test('ci.yml 被测树标记：整套检查里任一该跑的依赖被跳过都不记录，Node 目标按计划跳过不算', () => {
  const { jobs } = parse(workflow('ci.yml'), { merge: true })
  const { needs } = jobs.tested
  const required = needs.filter((id) => !NODE_JOBS.includes(id))
  const all = Object.keys(jobs).filter((id) => !['tested', 'result', ...NODE_JOBS].includes(id))
  assert.deepEqual([...required].sort(), all.sort(), 'tested 要等全部 job')
  // 把 GitHub 表达式当 JS 求值：这里只用到状态函数、==、&&、! 和 needs.<job>.…
  const expression = jobs.tested.if
    .replace(/^\$\{\{|\}\}$/g, '')
    .replace(/needs\.([\w-]+)/g, "needs['$1']")
  const evaluate = new Function('needs', 'failure', 'cancelled', `return ${expression}`)
  const records = (overrides = {}) => {
    const results = Object.fromEntries(
      needs.map((id) => [id, { result: overrides[id] ?? 'success', outputs: { mode: 'full' } }]),
    )
    return evaluate(
      results,
      () => Object.values(results).some(({ result }) => result === 'failure'),
      () => false,
    )
  }
  assert.equal(records(), true)
  for (const id of required)
    assert.equal(records({ [id]: 'skipped' }), false, `${id} 被跳过时 tested 的 if 要写明它`)
  for (const id of needs.filter((name) => NODE_JOBS.includes(name)))
    assert.equal(records({ [id]: 'skipped' }), true, `${id} 按计划可跳过`)
})

// 本项目删除了 Node 目标作业（docs/ci.md 开头）：本仓库 ci.yml 已是删掉后的形态，夹具无从删起，跳过；
// 同一判定由下一条用例的内联衍生项目夹具覆盖
const hasNodeJobsInCi = NODE_JOBS.some((id) => nodeJobsOf(workflow('ci.yml')).actual.includes(id))

test('删掉 Node 目标作业的完整 ci.yml：清空 CI_NODE_JOBS 前报错并给出正确写法，清空后通过', {
  skip: !hasNodeJobsInCi,
}, () => {
  const real = workflow('ci.yml')
  const derived = withoutJobs(real, NODE_JOBS)
  assert.deepEqual(nodeJobsOf(derived).actual, [], '夹具里不能再有 Node 目标作业')
  assert.throws(() => assertNodeJobRules(derived), /应写 CI_NODE_JOBS: ''/)
  const cleared = derived.replace(/^( +CI_NODE_JOBS:).*$/m, "$1 ''")
  assert.notEqual(cleared, derived)
  assert.deepEqual(assertNodeJobRules(cleared), [])
  // 只删了一个作业：报错给出剩下的两项
  assert.throws(
    () => assertNodeJobRules(withoutJobs(real, ['node-build'])),
    /应写 CI_NODE_JOBS: node-web node-jobs（/,
  )
})

test('CI_NODE_JOBS 一致性检查：衍生项目形态、锚点、行尾注释与引号键都判得对', () => {
  const changes = (declared) => `  changes:
    steps:
      - id: plan
        env:
          CI_NODE_JOBS: ${declared}
        run: node scripts/ci/plan.mjs
`
  // 衍生项目删掉了 Node 目标：声明为空才通过
  const derived = `jobs:\n${changes("''")}  lint: # 行尾注释\n    steps:\n      - run: echo node-web\n`
  assert.deepEqual(assertNodeJobsDeclared(derived), [])
  assert.throws(() => assertNodeJobsDeclared(derived.replace("''", 'node-web')), /CI_NODE_JOBS/)
  // 锚点与合并键：job 由别名展开也算实际存在
  const anchored = `x-node: &node\n  runs-on: ubuntu-latest\njobs:\n${changes('node-web node-jobs')}  "node-web": # 注释\n    <<: *node\n  'node-jobs': *node\n`
  assert.deepEqual(assertNodeJobsDeclared(anchored), ['node-web', 'node-jobs'])
  assert.throws(
    () => assertNodeJobsDeclared(anchored.replace('node-web node-jobs', "''")),
    /CI_NODE_JOBS/,
  )
  // 声明本身用锚点引用
  const aliasDecl = `x-ids: &ids node-web\njobs:\n${changes('*ids')}  node-web: {}\n`
  assert.deepEqual(assertNodeJobsDeclared(aliasDecl), ['node-web'])
  // 没有声明
  assert.throws(
    () => assertNodeJobsDeclared('jobs:\n  changes:\n    steps:\n      - id: plan\n'),
    /应写 CI_NODE_JOBS: ''/,
  )
})

test('Selfhost images 与 disabled features 在 PR 上只随「可以合并」标签运行', () => {
  for (const name of ['selfhost-images.yml', 'selfhost-features.yml']) {
    if (!existsSync(join(WORKFLOWS, name))) continue
    const text = workflow(name)
    assert.match(
      text,
      /^ {2}pull_request:\n(?: {4}#.*\n)* {4}types: \[opened, synchronize, reopened, labeled\]$/m,
      `${name}：PR 触发与 ci.yml 相同（标签之后的推送照常运行）`,
    )
    const jobs = [...text.slice(text.indexOf('\njobs:\n')).matchAll(/^ {2}([\w-]+):\n/gm)].map(
      (m) => m[1],
    )
    assert.ok(jobs.length > 0, name)
    for (const id of jobs)
      assert.match(
        jobBlock(text, id),
        /github\.event_name != 'pull_request' \|\|\s+\(contains\(github\.event\.pull_request\.labels\.\*\.name, '[^']+'\) &&\s+\(github\.event\.action != 'labeled' \|\| github\.event\.label\.name == '[^']+'\)\)/,
        `${name} 的 ${id}：PR 上只在带「${READY_LABEL}」标签时运行，其他标签事件跳过（docs/ci.md §5）`,
      )
    const block = /^concurrency:\n((?: {2}.*\n)+)/m.exec(text)?.[1] ?? ''
    assert.match(
      block,
      /github\.event\.action != 'labeled' \|\| github\.event\.label\.name == /,
      `${name}：其他标签事件不取消正在跑的运行`,
    )
  }
})

test('部署与发布的排队运行逐个保留（queue: max）', () => {
  for (const name of ['deploy-staging.yml', 'deploy-production.yml', 'selfhost-publish.yml']) {
    if (!existsSync(join(WORKFLOWS, name))) continue
    const block = /^concurrency:\n((?: {2}.*\n)+)/m.exec(workflow(name))?.[1] ?? ''
    assert.match(block, /cancel-in-progress: false/, name)
    assert.match(
      block,
      /queue: max/,
      `${name}：默认只留一个排队运行，较早的会被替换（docs/ci.md §4）`,
    )
  }
})

test('预发配置完整或完全没有；模板仓库必须带预发', () => {
  // 与发布门禁同一个判断（stagingPresence）：工作流与两份 env.staging 只删一部分时直接报错
  const hasStaging = stagingPresence(ROOT)
  // 只有模板本身（带发版脚本）必须有预发；新生成的衍生项目不带预发（drop-derived-staging D1）
  if (!existsSync(join(ROOT, 'scripts/template-release.mjs'))) return
  assert.ok(
    hasStaging,
    '模板必须保留预发（deploy-staging.yml 与 web / jobs 的 env.staging）：正式发布与模板发版门槛以它判断是否要求预发成功。衍生项目才可以没有预发',
  )
})

/**
 * 生产发布的线上版本核对（docs/ci.md §9）：各步部署（jobs、分享卡渲染 Worker、web）各写自己的上传输出，健康检查后、冒烟前运行核对，
 * 核对步骤不得被条件跳过或吞掉失败。约定写法（docs/ci.md §9）。各输出路径是固定常量，核对命令逐字比对：
 * 不解析 Bash 参数，任何改写（换路径、加重复参数、|| true）都和常量对不上。改约定时改这里并同步 workflow。
 */
const JOBS_UPLOAD_OUTPUT = '${{ runner.temp }}/wrangler-jobs.ndjson'
const WEB_UPLOAD_OUTPUT = '${{ runner.temp }}/wrangler-web.ndjson'
const SHARE_RENDERER_UPLOAD_OUTPUT = '${{ runner.temp }}/wrangler-share-renderer.ndjson'
const AUTH_UPLOAD_OUTPUT = '${{ runner.temp }}/wrangler-auth.ndjson'
const VERIFY_ACTIVATION_RUN =
  'node "$RELEASE_TOOLS/../deploy/verify-activation.mjs" --jobs "$RUNNER_TEMP/wrangler-jobs.ndjson" --web "$RUNNER_TEMP/wrangler-web.ndjson" --share-renderer "$RUNNER_TEMP/wrangler-share-renderer.ndjson" --auth "$RUNNER_TEMP/wrangler-auth.ndjson" --health "$PRODUCTION_URL/api/health" --web-config apps/web/dist/server/wrangler.json'

/** 预发用同一核对脚本，只把健康地址换成 STAGING_URL（预发没有 PRODUCTION_URL）。 */
const STAGING_VERIFY_ACTIVATION_RUN = VERIFY_ACTIVATION_RUN.replace(
  '$PRODUCTION_URL/api/health',
  '$STAGING_URL/api/health',
)

function productionVerifyProblems(
  workflowDoc,
  { run = VERIFY_ACTIVATION_RUN, smokeStep = 'Read-only smoke test production' } = {},
) {
  const job = workflowDoc?.jobs?.deploy
  const steps = job?.steps ?? []
  const find = (title) => steps.findIndex((step) => step.name === title)
  const problems = []
  for (const [title, expected] of [
    ['Deploy built jobs', JOBS_UPLOAD_OUTPUT],
    ['Deploy built share renderer', SHARE_RENDERER_UPLOAD_OUTPUT],
    ['Deploy built auth worker', AUTH_UPLOAD_OUTPUT],
    ['Deploy built web', WEB_UPLOAD_OUTPUT],
  ]) {
    const output = steps[find(title)]?.env?.WRANGLER_OUTPUT_FILE_PATH
    if (output !== expected)
      problems.push(`${title} 的 WRANGLER_OUTPUT_FILE_PATH 要写成 ${expected}（现为 ${output}）`)
  }
  // web 经服务绑定调用渲染 Worker 与登录 Worker：两者必须在 jobs 之后、web 之前部署
  const order = [
    'Deploy built jobs',
    'Deploy built share renderer',
    'Prepare auth worker config',
    'Deploy built auth worker',
    'Deploy built web',
  ].map(find)
  if (order.includes(-1))
    problems.push('缺少部署步骤：jobs、share renderer、auth worker、web 各一步')
  else if (order.some((index, i) => i > 0 && index < order[i - 1]))
    problems.push(
      '部署顺序要是 jobs → share renderer → auth worker → web（web 绑定这两个 Worker，必须后部署）',
    )
  const health = find('Confirm deployment health and version')
  const verifyIndex = find('Verify active Worker versions')
  const smoke = find(smokeStep)
  if (health < 0) problems.push('缺少健康检查步骤 Confirm deployment health and version')
  if (verifyIndex < 0) problems.push('缺少核对步骤 Verify active Worker versions')
  if (smoke < 0) problems.push(`缺少冒烟步骤 ${smokeStep}`)
  if (problems.some((line) => line.startsWith('缺少'))) return problems
  if (!(health < verifyIndex && verifyIndex < smoke))
    problems.push('核对步骤要在健康检查之后、冒烟之前')
  const verify = steps[verifyIndex]
  if (String(verify.run ?? '').trim() !== run) problems.push(`核对步骤的命令要逐字写成：${run}`)
  if (verify.if !== undefined) problems.push(`核对步骤不得带 if（现为 ${verify.if}）`)
  if (verify['continue-on-error'] !== undefined && verify['continue-on-error'] !== false)
    problems.push('核对步骤不得 continue-on-error，失败必须阻止发布')
  if (job['continue-on-error'] !== undefined && job['continue-on-error'] !== false)
    problems.push('deploy job 不得 continue-on-error')
  return problems
}

const productionWorkflow = () => parse(workflow('deploy-production.yml'))
const verifyHint =
  '（docs/ci.md §9：部署步骤的 WRANGLER_OUTPUT_FILE_PATH 与核对命令按本文件的约定常量逐字书写，核对步骤在健康检查后、冒烟前无条件运行）'

test('生产发布在健康检查后核对线上 Worker 版本，两次部署各自写出上传版本', () => {
  if (!existsSync(join(WORKFLOWS, 'deploy-production.yml'))) return
  assert.deepEqual(productionVerifyProblems(productionWorkflow()), [], verifyHint)
})

test('预发与生产一样记录各 Worker 的上传版本，健康检查后、冒烟前核对', () => {
  if (!existsSync(join(WORKFLOWS, 'deploy-staging.yml'))) return
  const staging = () => parse(workflow('deploy-staging.yml'))
  const options = { run: STAGING_VERIFY_ACTIVATION_RUN, smokeStep: 'Smoke test staging' }
  assert.deepEqual(productionVerifyProblems(staging(), options), [], verifyHint)
  const doc = staging()
  const renderer = doc.jobs.deploy.steps.find((step) => step.name === 'Deploy built share renderer')
  delete renderer.env.WRANGLER_OUTPUT_FILE_PATH
  assert.match(
    productionVerifyProblems(doc, options).join('\n'),
    /Deploy built share renderer 的 WRANGLER_OUTPUT_FILE_PATH 要写成/,
  )
})

test('生产在迁移数据库、部署任何 Worker 之前核对渲染请求协议版本', () => {
  if (!existsSync(join(WORKFLOWS, 'deploy-production.yml'))) return
  const steps = productionWorkflow().jobs.deploy.steps
  const at = (title) => steps.findIndex((step) => step.name === title)
  const check = at('Check share renderer protocol')
  assert.ok(check >= 0, '生产工作流要有 Check share renderer protocol 步骤')
  // 门禁停下时生产必须还没有任何变化：迁移与四个 Worker 的部署都排在它之后
  for (const title of [
    'Migrate production database',
    'Deploy built jobs',
    'Deploy built share renderer',
    'Deploy built auth worker',
    'Deploy built web',
  ]) {
    const index = at(title)
    assert.ok(index > check, `Check share renderer protocol 要排在「${title}」之前`)
  }
  assert.match(steps[check].run, /check-share-render-protocol\.mjs/)
  assert.equal(steps[check]['continue-on-error'], undefined)
})

test('预发在资源解析之后、迁移数据库和部署任何 Worker 之前，用与生产同一个门禁核对渲染请求协议', () => {
  if (!existsSync(join(WORKFLOWS, 'deploy-staging.yml'))) return
  const steps = parse(workflow('deploy-staging.yml')).jobs.deploy.steps
  const at = (title) => steps.findIndex((step) => step.name === title)
  const check = at('Check share renderer protocol')
  assert.ok(check >= 0, '预发工作流要有 Check share renderer protocol 步骤')
  assert.ok(
    at('Resolve deployment resources') < check,
    '协议核对要在 Resolve deployment resources 之后',
  )
  for (const title of [
    'Migrate staging database',
    'Deploy built jobs',
    'Deploy built share renderer',
    'Deploy built auth worker',
    'Deploy built web',
  ])
    assert.ok(at(title) > check, `Check share renderer protocol 要排在「${title}」之前`)
  const step = steps[check]
  assert.equal(
    step.run,
    'node "$RELEASE_TOOLS/../deploy/check-share-render-protocol.mjs" --root "$GITHUB_WORKSPACE" --env staging',
  )
  assert.equal(step.if, "hashFiles('apps/share-renderer/wrangler.jsonc') != ''")
  assert.equal(step['continue-on-error'], undefined)
})

test('构建文件在 source map 删除之后、迁移生产库和部署任何 Worker 之前存进桶，失败即停止发布', () => {
  for (const [file, args, after, before] of [
    [
      'deploy-production.yml',
      '--env production',
      'Upload server source maps to Sentry',
      ['Migrate production database', 'Deploy built jobs', 'Deploy built web'],
    ],
    [
      'deploy-staging.yml',
      '--env staging --setup',
      'Create Sentry release and upload server source maps',
      ['Deploy built jobs', 'Deploy built web'],
    ],
  ]) {
    if (!existsSync(join(WORKFLOWS, file))) continue
    const doc = parse(workflow(file))
    const steps = doc.jobs.deploy.steps
    const at = (title) => steps.findIndex((step) => step.name === title)
    const store = at('Store release assets')
    assert.ok(store >= 0, `${file} 要有 Store release assets 步骤`)
    assert.ok(at(after) >= 0 && at(after) < store, `${file}：要排在「${after}」之后`)
    for (const title of before)
      assert.ok(at(title) > store, `${file}：Store release assets 要排在「${title}」之前`)
    assert.equal(
      steps[store].run,
      `node "$RELEASE_TOOLS/../deploy/release-assets.mjs" ${args} --root "$GITHUB_WORKSPACE"`,
    )
    assert.equal(steps[store]['continue-on-error'], undefined)
    // 紧急发布的跳过选项：只在手动触发时有，默认关，整个工作流只有这一步读它
    assert.equal(steps[store].if, '${{ !inputs.skip_release_assets }}')
    const option = doc.on.workflow_dispatch.inputs.skip_release_assets
    assert.deepEqual([option.type, option.default], ['boolean', false])
    assert.equal(JSON.stringify(doc.jobs).split('skip_release_assets').length - 1, 1)
  }
})

test('生产版本核对守卫：删健康步骤、禁用或吞掉核对、两个 Worker 读同一份输出都会报出', () => {
  if (!existsSync(join(WORKFLOWS, 'deploy-production.yml'))) return
  const mutate = (change) => {
    const doc = productionWorkflow()
    const steps = doc.jobs.deploy.steps
    change(steps, (title) => steps.find((step) => step.name === title), doc)
    return productionVerifyProblems(doc).join('\n')
  }
  const cases = [
    [
      (steps) =>
        steps.splice(
          steps.findIndex((step) => step.name === 'Confirm deployment health and version'),
          1,
        ),
      /缺少健康检查步骤/,
    ],
    [
      (steps) =>
        steps.splice(
          steps.findIndex((step) => step.name === 'Verify active Worker versions'),
          1,
        ),
      /缺少核对步骤/,
    ],
    [
      (_steps, step) => {
        step('Verify active Worker versions').if = 'false'
      },
      /不得带 if/,
    ],
    [
      (_steps, step) => {
        step('Verify active Worker versions')['continue-on-error'] = true
      },
      /不得 continue-on-error/,
    ],
    [
      (_steps, _step, doc) => {
        doc.jobs.deploy['continue-on-error'] = true
      },
      /deploy job 不得 continue-on-error/,
    ],
    [
      (_steps, step) => {
        step('Verify active Worker versions').run += ' || true'
      },
      /命令要逐字写成/,
    ],
    [
      (_steps, step) => {
        const verify = step('Verify active Worker versions')
        verify.run = verify.run.replace('wrangler-jobs.ndjson', 'wrangler-web.ndjson')
      },
      /命令要逐字写成/,
    ],
    [
      (_steps, step) => {
        step('Deploy built jobs').env.WRANGLER_OUTPUT_FILE_PATH =
          step('Deploy built web').env.WRANGLER_OUTPUT_FILE_PATH
      },
      /Deploy built jobs 的 WRANGLER_OUTPUT_FILE_PATH 要写成/,
    ],
    [
      (_steps, step) => {
        delete step('Deploy built web').env.WRANGLER_OUTPUT_FILE_PATH
      },
      /Deploy built web 的 WRANGLER_OUTPUT_FILE_PATH 要写成/,
    ],
    [
      (_steps, step) => {
        delete step('Deploy built share renderer').env.WRANGLER_OUTPUT_FILE_PATH
      },
      /Deploy built share renderer 的 WRANGLER_OUTPUT_FILE_PATH 要写成/,
    ],
    [
      (steps) => {
        const index = steps.findIndex((step) => step.name === 'Deploy built share renderer')
        const [renderer] = steps.splice(index, 1)
        steps.splice(steps.findIndex((step) => step.name === 'Deploy built web') + 1, 0, renderer)
      },
      /部署顺序要是 jobs → share renderer → auth worker → web/,
    ],
    [
      (steps) => {
        const index = steps.findIndex((step) => step.name === 'Deploy built auth worker')
        const [auth] = steps.splice(index, 1)
        steps.splice(steps.findIndex((step) => step.name === 'Deploy built web') + 1, 0, auth)
      },
      /部署顺序要是 jobs → share renderer → auth worker → web/,
    ],
    [
      (steps) => {
        const index = steps.findIndex((step) => step.name === 'Verify active Worker versions')
        const [verify] = steps.splice(index, 1)
        steps.push(verify)
      },
      /健康检查之后、冒烟之前/,
    ],
    // 上轮文本解析漏掉或误判的写法：引号展开后的重复参数、等价路径、相对路径，一律对不上常量
    ...[
      ' --"jobs" "$RUNNER_TEMP/wrangler-web.ndjson"',
      ' --web "$RUNNER_TEMP/wrangler-web.ndjson"',
    ].map((extra) => [
      (_steps, step) => {
        step('Verify active Worker versions').run += extra
      },
      /命令要逐字写成/,
    ]),
    ...[
      ['"$RUNNER_TEMP/wrangler-jobs.ndjson"', '"./$RUNNER_TEMP/wrangler-jobs.ndjson"'],
      ['"$RUNNER_TEMP/wrangler-jobs.ndjson"', '"$RUNNER_TEMP"/./wrangler-jobs.ndjson'],
    ].map(([from, to]) => [
      (_steps, step) => {
        const verify = step('Verify active Worker versions')
        verify.run = verify.run.replace(from, to)
      },
      /命令要逐字写成/,
    ]),
    [
      (_steps, step) => {
        step('Deploy built jobs').env.WRANGLER_OUTPUT_FILE_PATH =
          '${{ runner.temp }}/./wrangler-jobs.ndjson'
      },
      /Deploy built jobs 的 WRANGLER_OUTPUT_FILE_PATH 要写成/,
    ],
  ]
  for (const [change, expected] of cases) assert.match(mutate(change), expected)
})

/** 本仓库脚本的相对 import 闭包 */
function localImports(entries) {
  const seen = new Set()
  const queue = [...entries]
  while (queue.length) {
    const file = queue.pop()
    if (seen.has(file) || !existsSync(join(ROOT, file))) continue
    seen.add(file)
    for (const m of read(file).matchAll(/(?:import|from)\s*\(?\s*['"](\.[^'"]+)['"]/g))
      queue.push(relative(ROOT, resolve(dirname(join(ROOT, file)), m[1])))
  }
  return [...seen]
}

/** workflow 用到的本地 action 及其嵌套引用 */
function localActions(text) {
  const seen = new Set()
  const queue = [...text.matchAll(/uses: \.\/(\.github\/actions\/[\w-]+)/g)].map((m) => m[1])
  while (queue.length) {
    const dir = queue.pop()
    if (seen.has(dir)) continue
    seen.add(dir)
    for (const m of read(`${dir}/action.yml`).matchAll(/uses: \.\/(\.github\/actions\/[\w-]+)/g))
      queue.push(m[1])
  }
  return [...seen]
}

test('Selfhost 路径过滤覆盖任务直接读取的脚本、共用步骤、模板开关与依赖清单', () => {
  const required = {
    'selfhost-features.yml': [
      ...localImports(['scripts/selfhost-features.mjs', 'scripts/create-project.mjs']),
      'template.config.ts',
      'pnpm-lock.yaml',
      'package.json',
      'apps/web/package.json',
    ],
    'selfhost-images.yml': ['template.config.ts', 'pnpm-lock.yaml', 'package.json'],
    'selfhost-deploy.yml': ['deploy/selfhost/deploy.py'],
  }
  for (const [name, files] of Object.entries(required)) {
    if (!existsSync(join(WORKFLOWS, name))) continue
    const text = workflow(name)
    const paths = parse(text).on?.pull_request?.paths ?? []
    assert.ok(paths.length > 0, `${name}：路径表读不全`)
    for (const file of [...files, ...localActions(text).map((dir) => `${dir}/action.yml`)])
      assert.ok(matchesPaths(paths, file), `${name} 的路径表没有覆盖 ${file}`)
    assert.ok(!matchesPaths(paths, 'docs/ci.md'), `${name}：纯文档不触发`)
  }
})

test('预发工作流的健康检查与站点隔离步骤：新旧提交各自找到脚本，参数原样传入', {
  skip: !existsSync(join(WORKFLOWS, 'deploy-staging.yml')) && '仓库不带预发',
}, () => {
  const steps = Object.values(parse(workflow('deploy-staging.yml')).jobs).flatMap(
    (job) => job.steps ?? [],
  )
  const step = (name) => {
    const found = steps.find((item) => item.name === name)
    assert.ok(found?.run, `deploy-staging.yml 缺少步骤「${name}」`)
    return found.run
  }
  const cases = [
    [
      'Confirm deployment health and version',
      'wait-healthy.mjs',
      ['https://s.example/api/health', 'c'.repeat(40)],
    ],
    ['Check site isolation', 'check-site-isolation.mjs', ['staging', 'https://s.example']],
  ]
  for (const [name, file, args] of cases) {
    // 项目改动：预发不跑站点隔离（两站 SEO 源构建期固定为正式域名，见 deploy-staging.yml 注释），生产发布仍跑
    if (name === 'Check site isolation' && !steps.some((item) => item.name === name)) continue
    // deploy 是迁移后的新路径，staging 是迁移前旧 main 提交里的路径
    for (const dir of ['deploy', 'staging', null]) {
      const root = mkdtempSync(join(tmpdir(), 'staging-step-'))
      try {
        if (dir) {
          mkdirSync(join(root, 'scripts', dir), { recursive: true })
          writeFileSync(
            join(root, 'scripts', dir, file),
            `console.log(JSON.stringify([${JSON.stringify(dir)}, ...process.argv.slice(2)]))\n`,
          )
        }
        const result = spawnSync('bash', ['-e', '-c', step(name)], {
          cwd: root,
          encoding: 'utf8',
          env: { ...process.env, STAGING_URL: 'https://s.example', DEPLOY_SHA: 'c'.repeat(40) },
        })
        if (!dir) {
          assert.notEqual(result.status, 0, `${name}：新旧脚本都不存在时必须失败`)
          continue
        }
        assert.equal(result.status, 0, `${name}（${dir}）：${result.stderr}`)
        assert.deepEqual(JSON.parse(result.stdout), [dir, ...args], `${name}（${dir}）`)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  }
})
