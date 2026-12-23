import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { nightlyProblems, queueProblems, smokeProblems } from './check-nightly.mjs'

const current = readFileSync(
  join(import.meta.dirname, '..', '.github', 'workflows', 'nightly.yml'),
  'utf8',
)

test('当前 nightly.yml 通过', () => {
  assert.deepEqual(nightlyProblems(current), [])
  assert.deepEqual(queueProblems(current), [])
})

test('并发组去掉 queue: max 被拦下', () => {
  const without = current.replace(/^ {2}queue: max.*\n/m, '')
  assert.notEqual(without, current)
  assert.ok(queueProblems(without).some((p) => p.includes('queue: max')))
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

test('摘掉上传步骤、去掉步骤上限或 --global-timeout 都会被拦下', () => {
  const noUpload = current.replace(
    /\n {6}- uses: actions\/upload-artifact@v6[\s\S]*?if-no-files-found: ignore/g,
    '',
  )
  assert.ok(nightlyProblems(noUpload).some((p) => p.includes('要有上传报告')))
  const noStepTimeout = current.replace(
    /\n {8}timeout-minutes: \$\{\{ matrix\.step_timeout \}\}/,
    '',
  )
  assert.ok(
    nightlyProblems(noStepTimeout).some((p) => p.includes('步骤要有自己的 timeout-minutes')),
  )
  const noGlobal = current.replace(/ --global-timeout=1200000/g, '')
  assert.ok(nightlyProblems(noGlobal).some((p) => p.includes('--global-timeout')))
})

test('矩阵单项缺上限、超时顺序颠倒都会被拦下（逐项核对实际值）', () => {
  // full-1 删掉 step_timeout
  const noStep = current.replace(/\n {12}step_timeout: 75/, '')
  assert.ok(
    nightlyProblems(noStep).some((p) =>
      p.includes('e2e (full-1): 缺少 测试步骤的 timeout-minutes'),
    ),
  )
  // 步骤上限超出 job
  const stepOverJob = current.replace(/step_timeout: 13/, 'step_timeout: 25')
  assert.ok(nightlyProblems(stepOverJob).some((p) => p.includes('e2e (subject-chat): 上限顺序')))
  // Playwright 超出步骤（pvuv：步骤 22 分钟，Playwright 改成 25 分钟）
  const globalOverStep = current.replace(
    /playwright\.pvuv\.config\.ts --reporter=github,html --global-timeout=1200000/,
    'playwright.pvuv.config.ts --reporter=github,html --global-timeout=1500000',
  )
  assert.ok(nightlyProblems(globalOverStep).some((p) => p.includes('e2e (pvuv): 上限顺序')))
  // 直接执行的步骤（多空间）：步骤上限超出 job
  const directOver = current.replace(/timeout-minutes: 22\n/, 'timeout-minutes: 40\n')
  assert.ok(nightlyProblems(directOver).some((p) => p.includes('e2e-multi-tenant: 上限顺序')))
})

test('矩阵项字段换顺序、job 实际上限改小都按实际值核对（逆向用例）', () => {
  // subject-chat 把 timeout 键挪到 suite 前，步骤 25 分钟超出任务 20 分钟
  const reordered = current.replace(
    /- suite: subject-chat\n {12}timeout: 20\n {12}step_timeout: 13/,
    '- timeout: 20\n            suite: subject-chat\n            step_timeout: 25',
  )
  assert.notEqual(reordered, current)
  assert.ok(nightlyProblems(reordered).some((p) => p.includes('e2e (subject-chat): 上限顺序')))
  // 矩阵任务实际使用的 timeout-minutes 改成写死 10 分钟：三个套件的步骤都超出
  const jobTen = current.replace(
    /timeout-minutes: \$\{\{ matrix\.timeout \}\}/,
    'timeout-minutes: 10',
  )
  assert.notEqual(jobTen, current)
  const problems = nightlyProblems(jobTen)
  for (const suite of ['full-1', 'full-2', 'subject-chat', 'pvuv'])
    assert.ok(
      problems.some((p) => p.includes(`e2e (${suite}): 上限顺序`)),
      suite,
    )
})

test('全量分片：重复编号、缺少 --shard、片数不符都会被拦下（Nightly #448）', () => {
  const duplicate = current.replace('--shard=2/2', '--shard=1/2')
  assert.notEqual(duplicate, current)
  assert.ok(nightlyProblems(duplicate).some((p) => p.includes('编号 1/2 出现 2 次')))
  assert.ok(nightlyProblems(duplicate).some((p) => p.includes('编号 2/2 出现 0 次')))
  const noFlag = current.replace(' --shard=2/2', '')
  assert.notEqual(noFlag, current)
  assert.ok(
    nightlyProblems(noFlag).some((p) => p.includes('e2e (full-2): 全量分片的命令缺少 --shard')),
  )
  const wrongTotal = current.replace('--shard=2/2', '--shard=2/3')
  assert.ok(nightlyProblems(wrongTotal).some((p) => p.includes('片数要一致')))
})

test('合并前冒烟：上限按实际值核对，两份与配置的项目一一对应', () => {
  const root = join(import.meta.dirname, '..')
  const ci = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8')
  const config = readFileSync(join(root, 'apps', 'web', 'playwright.smoke.config.ts'), 'utf8')
  assert.deepEqual(smokeProblems(ci, config), [])
  /** 改坏一处后必须报出对应问题；先确认替换确实生效 */
  const broken = (text, from, to, expected, which = 'ci') => {
    const changed = text.replace(from, to)
    assert.notEqual(changed, text, String(from))
    const problems = which === 'ci' ? smokeProblems(changed, config) : smokeProblems(ci, changed)
    assert.ok(
      problems.some((p) => p.includes(expected)),
      `${expected}：${problems.join('；')}`,
    )
  }
  const stepLimit = /(name: Run local e2e smoke\n {8}timeout-minutes: )\d+/
  broken(ci, stepLimit, '$15', '上限顺序') // 短于 Playwright
  broken(ci, stepLimit, '$120', '上限顺序') // 超出 job
  broken(ci, '--global-timeout=480000', '--global-timeout=720000', '上限顺序')
  broken(ci, ' --global-timeout=480000', '', '缺少 Playwright 的 --global-timeout')
  broken(ci, /(name: Run local e2e smoke)\n {8}timeout-minutes: \d+/, '$1', '缺少 测试步骤的')
  broken(ci, 'part: [smoke-1, smoke-2]', 'part: [smoke-1]', '一一对应')
  broken(ci, 'part: [smoke-1, smoke-2]', 'part: [smoke-1, smoke-1]', '一一对应')
  broken(ci, 'part: [smoke-1, smoke-2]', "part: ['smoke-1,smoke-2']", '一一对应')
  broken(ci, ' --project=${{ matrix.part }}', '', '冒烟命令只能是')
  broken(ci, 'playwright-smoke-report-${{ matrix.part }}', 'playwright-smoke-report', '报告名')
  broken(ci, /(e2e-smoke:[\s\S]*?)fail-fast: false/, '$1fail-fast: true', 'fail-fast')
  // 改小矩阵：总检查只看到整个 job 的一个结果，少一份看不出来
  const matrix = '        part: [smoke-1, smoke-2]\n'
  const extra = (line) => `${matrix}        ${line}\n`
  broken(ci, matrix, extra('exclude: [{ part: smoke-2 }]'), '矩阵只能有写死的 part')
  broken(ci, matrix, extra('include: [{ part: smoke-1, extra: 1 }]'), '矩阵只能有写死的 part')
  broken(ci, matrix, extra('os: [ubuntu-latest]'), '矩阵只能有写死的 part')
  broken(ci, `matrix:\n${matrix}`, "matrix: ${{ fromJSON('{}') }}\n", '矩阵只能有写死的 part')
  broken(ci, 'part: [smoke-1, smoke-2]', "part: ['${{ inputs.part }}']", '矩阵只能有写死的 part')
  // 某一份跳过或吞掉失败
  const jobIf = /(e2e-smoke:\n {4}needs: changes\n {4}if: needs\.changes\.outputs\.mode == 'full')/
  broken(ci, jobIf, "$1 && matrix.part == 'smoke-1'", 'job 的 if 只能是')
  const stepName = /( {6}- name: Run local e2e smoke\n)/
  broken(ci, stepName, "$1        if: matrix.part == 'smoke-1'\n", '不能带 if')
  broken(ci, stepName, '$1        continue-on-error: true\n', 'continue-on-error')
  broken(ci, '--global-timeout=480000', '--global-timeout=480000 || true', '冒烟命令只能是')
  broken(ci, '--global-timeout=480000', '--global-timeout=480000 --grep=x', '冒烟命令只能是')
  broken(config, "name: 'smoke-2'", "name: 'smoke-3'", '一一对应', 'config')
  broken(
    config,
    "'hydration.spec.ts',",
    "'hydration.spec.ts',\n      'smoke.spec.ts',",
    '写了多次',
    'config',
  )
})
