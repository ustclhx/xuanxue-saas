import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { emptyReason, FIELDS, run, SECTION_TITLE, sectionBody } from './check-pr-ui-text.mjs'

// 每条规则都在临时 git 仓库里提交改动前后的文件，用真实的 git diff 跑检测。
const repos = []
after(() => {
  for (const dir of repos) rmSync(dir, { recursive: true, force: true })
})

function git(cwd, ...args) {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd, encoding: 'utf8' },
  )
}

function write(cwd, files) {
  for (const [file, content] of Object.entries(files)) {
    const path = join(cwd, file)
    if (content === null) rmSync(path, { force: true })
    else {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content)
    }
  }
}

/** 建仓库：提交 before，再提交 after（值为 null 表示删除）；返回仓库目录 */
function repo(before, afterFiles, { rename } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'pr-ui-text-'))
  repos.push(cwd)
  git(cwd, 'init', '-q', '-b', 'main')
  write(cwd, { 'README.md': 'base\n', ...before })
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-q', '-m', 'before')
  git(cwd, 'tag', 'base')
  if (rename) git(cwd, 'mv', rename[0], rename[1])
  write(cwd, afterFiles)
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-q', '-m', 'after', '--allow-empty')
  return cwd
}

const noReview = `## 做了什么\n改了点东西\n\n## ${SECTION_TITLE}\n无\n`
const filled = [
  '## 做了什么',
  '改文案',
  '',
  `## ${SECTION_TITLE}`,
  '<!-- 填写说明 -->',
  `- ${FIELDS[0]}：readings_unlock_note（en、zh-Hans）`,
  `- ${FIELDS[1]}：~/neon/readings-unlock.txt`,
  `- ${FIELDS[2]}：全部采纳，没有未采纳项`,
  '',
  '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
].join('\n')

/** 检测结果里的文件名 */
function changedFiles(cwd) {
  return run({ cwd, base: 'base', head: 'HEAD', body: noReview }).changes.map(
    (change) => change.file,
  )
}

/** 每个用例一个文件，放进同一个仓库，省去反复建仓库 */
function casesRepo(cases, wrap = (text) => text) {
  const files = cases.map((_, index) => `apps/web/src/features/x/case-${index}.tsx`)
  const cwd = repo(
    Object.fromEntries(cases.map(([before], index) => [files[index], wrap(before)])),
    Object.fromEntries(cases.map(([, afterFile], index) => [files[index], wrap(afterFile)])),
  )
  return { files, changed: changedFiles(cwd) }
}

const tsx = (inner) => `export function View() {\n  return (\n${inner}\n  )\n}\n`
const C = 'apps/web/src/features/x/view.tsx'

describe('识别界面文字改动（真实 git diff）', () => {
  it('翻译 JSON、插件翻译、邮件文案改了就算，删掉整个文件也算', () => {
    const cwd = repo(
      {
        'apps/web/messages/en/billing.json': '{"a":"Pay"}\n',
        'apps/web/messages/ko/old.json': '{"a":"x"}\n',
        'packages/email/src/messages.ts': "export const a = 'Hi'\n",
        'plugins/media/messages/en/media.json': '{"a":"x"}\n',
        'packages/billing/src/signup.ts': 'export const a = 1\n',
      },
      {
        'apps/web/messages/en/billing.json': '{"a":"Pay now"}\n',
        'apps/web/messages/ko/old.json': null,
        'packages/email/src/messages.ts': "export const a = 'Hello'\n",
        'plugins/media/messages/en/media.json': '{"a":"y"}\n',
        'packages/billing/src/signup.ts': 'export const a = 2\n',
      },
    )
    assert.deepEqual(changedFiles(cwd), [
      'apps/web/messages/en/billing.json',
      'apps/web/messages/ko/old.json',
      'packages/email/src/messages.ts',
      'plugins/media/messages/en/media.json',
    ])
  })

  it('中文文件名不被 git 转义漏掉', () => {
    const file = 'apps/web/src/features/x/开始使用.tsx'
    const cwd = repo(
      { [file]: tsx('    <p>旧的说明</p>'), 'apps/web/messages/zh-Hans/新文案.json': '{}\n' },
      {
        [file]: tsx('    <p>新的说明</p>'),
        'apps/web/messages/zh-Hans/新文案.json': '{"a":"b"}\n',
      },
    )
    assert.deepEqual(changedFiles(cwd), ['apps/web/messages/zh-Hans/新文案.json', file])
  })

  it('可读属性：和 className 同行的 aria-label、单词 placeholder、中点分隔的 title、无空格中文都算', () => {
    const cases = [
      [
        '<button className="x" onClick={close}>',
        '<button className="x" aria-label="Close dialog" onClick={close}>',
      ],
      ['<input type="search" />', '<input type="search" placeholder="Search" />'],
      ['<Field title="Input" />', '<Field title="Input · Textarea" />'],
      ['<input name="key" />', '<input name="key" aria-label="密钥名称" />'],
      ['<img src={src} />', '<img src={src} alt={"Logo"} />'],
      ['<Empty />', "<Empty emptyText='Nothing here' />"],
    ]
    const { files, changed } = casesRepo(cases, (line) => tsx(`    ${line}`))
    assert.deepEqual(changed, files)
  })

  it('JSX 文字：独占一行的中文、单个词、同行的 >文字< 都算', () => {
    const cases = [
      [tsx('    <p>\n      旧说明\n    </p>'), tsx('    <p>\n      新说明\n    </p>')],
      [
        tsx('    <button>\n      Save\n    </button>'),
        tsx('    <button>\n      Publish\n    </button>'),
      ],
      [
        tsx('    <button onClick={save}>Save</button>'),
        tsx('    <button onClick={save}>Save draft</button>'),
      ],
    ]
    const { files, changed } = casesRepo(cases)
    assert.deepEqual(changed, files)
  })

  it('只删掉一行 JSX 文案也算', () => {
    const cwd = repo(
      { [C]: tsx('    <div>\n      <h2>标题</h2>\n      <p>补充说明</p>\n    </div>') },
      { [C]: tsx('    <div>\n      <h2>标题</h2>\n    </div>') },
    )
    const [change] = run({ cwd, base: 'base', body: noReview }).changes
    assert.deepEqual(change, { file: C, removed: ['补充说明'], added: [] })
  })

  it('把 m.save() 换成 m.publish() 算改文字', () => {
    const cwd = repo(
      { [C]: tsx('    <button onClick={save}>{m.save()}</button>') },
      { [C]: tsx('    <button onClick={save}>{m.publish()}</button>') },
    )
    assert.deepEqual(changedFiles(cwd), [C])
  })

  it('文案模块（copy.ts）里的字面量改了算，只改类型或 case 键名不算', () => {
    const copy = 'apps/web/src/features/x/copy.ts'
    const types = 'apps/web/src/features/x/copy/types.ts'
    const keys = 'apps/web/src/features/x/reason-copy.ts'
    const reason = (cases) =>
      `export function reasonCopy(reason) {\n  switch (reason) {\n${cases}    default:\n      return m.reason_other()\n  }\n}\n`
    const cwd = repo(
      {
        [copy]: "export const copy = {\n  home: '首页',\n  next: '下一页',\n}\n",
        [types]: 'export interface Copy {\n  home: string\n}\n',
        [keys]: reason(''),
      },
      {
        [copy]: "export const copy = {\n  home: '主页',\n  next: '下一页',\n}\n",
        [types]: 'export interface Copy {\n  readonly home: string\n}\n',
        [keys]: reason("    case 'blacklisted':\n    case 'used':\n"),
      },
    )
    assert.deepEqual(changedFiles(cwd), [copy])
  })

  it('文字值和次数不变就放行：只改事件、改排版、挪位置、只改样式、只改类型', () => {
    const cases = [
      [
        tsx('    <button onClick={save}>Save changes</button>'),
        tsx('    <button onClick={submit}>Save changes</button>'),
      ],
      [
        tsx('    <button\n      onClick={save}\n    >\n      Save changes\n    </button>'),
        tsx(
          '    <button\n      onClick={submit}\n      disabled={busy}\n    >\n      Save changes\n    </button>',
        ),
      ],
      [
        tsx('    <button onClick={save}>Save changes</button>'),
        tsx('    <button onClick={save}>\n      Save changes\n    </button>'),
      ],
      [
        tsx('    <p className="a" aria-label="说明">{m.note()}</p>'),
        tsx('    <p className="b" aria-label="说明">{m.note()}</p>'),
      ],
      [
        'type Props = {\n  reason: Reason\n}\n',
        'type Props = {\n  reason?: Reason | null\n  dailyClaim: DailyCreditsClaim | null | undefined\n  pathname?: string\n}\n',
      ],
      [
        'const isBig = width > breakpoint\nexport const v = isBig\n',
        'const isBig = width > limit\nexport const v = isBig\n',
      ],
      [
        'const s = useState<Item | null>(null)\nconst cls = `\n  flex items-center\n`\n',
        'const s = useState<Item | undefined>(undefined)\nconst cls = `\n  flex items-start\n`\n',
      ],
    ]
    assert.deepEqual(casesRepo(cases).changed, [])
  })

  it('测试文件、注释、改名不算', () => {
    const cwd = repo(
      {
        'apps/web/src/features/x/view.test.tsx': tsx('    <p>Only in a test</p>'),
        'apps/web/e2e/flow.spec.tsx': tsx('    <p>e2e</p>'),
        [C]: tsx('    // 旧注释\n    <p>{m.a()}</p>'),
        'apps/web/src/features/x/old-name.tsx': tsx('    <p>Hello there</p>'),
      },
      {
        'apps/web/src/features/x/view.test.tsx': tsx('    <p>Changed in a test</p>'),
        'apps/web/e2e/flow.spec.tsx': tsx('    <p>e2e changed</p>'),
        [C]: tsx('    // 新注释\n    {/* 中文注释 */}\n    <p>{m.a()}</p>'),
      },
      { rename: ['apps/web/src/features/x/old-name.tsx', 'apps/web/src/features/x/new-name.tsx'] },
    )
    assert.deepEqual(changedFiles(cwd), [])
  })
})

describe('核对说明里的复审栏（真实 git diff 改了翻译文件）', () => {
  const cwd = repo(
    { 'apps/web/messages/en/readings.json': '{"a":"Unlock"}\n' },
    { 'apps/web/messages/en/readings.json': '{"a":"Unlock now"}\n' },
  )
  const check = (body) => run({ cwd, base: 'base', body })
  const section = (lines) => `## 做了什么\n改文案\n\n## ${SECTION_TITLE}\n${lines.join('\n')}\n`
  const three = (a, b, c) =>
    section([`- ${FIELDS[0]}：${a}`, `- ${FIELDS[1]}：${b}`, `- ${FIELDS[2]}：${c}`])

  it('三项都有实际内容时通过（末尾署名不影响）', () => {
    assert.equal(check(filled).code, 0)
    assert.equal(
      check(
        section([
          `- **${FIELDS[0]}**：`,
          '  - readings 的解锁按钮',
          `- 原始意见: https://example.com/neon/1`,
          `- ${FIELDS[2]}：采纳两条；不采纳「立即」的改法，按钮已有箭头`,
        ]),
      ).code,
      0,
    )
  })

  it('缺这一栏、整栏写在注释里、只有模板占位、原样提交模板都失败，并说明怎么补', () => {
    const template = readFileSync(
      fileURLToPath(new URL('../.github/pull_request_template.md', import.meta.url)),
      'utf8',
    )
    for (const body of [
      template,
      '## 做了什么\n改文案',
      `<!--\n## ${SECTION_TITLE}\n- ${FIELDS[0]}：a\n- ${FIELDS[1]}：b\n- ${FIELDS[2]}：c\n-->`,
      section([
        '<!--',
        `- ${FIELDS[0]}：键名`,
        '-->',
        `- ${FIELDS[0]}：`,
        `- ${FIELDS[1]}：`,
        `- ${FIELDS[2]}：`,
      ]),
    ]) {
      const result = check(body)
      assert.equal(result.code, 1, body)
      assert.match(result.message, /apps\/web\/messages\/en\/readings\.json/)
      assert.match(result.message, /pull_request_template\.md/)
      assert.match(result.message, /自动重跑/)
    }
  })

  it('常见的「无」写法、「已复审」、署名、占位都不算填写，报错点明是哪一项', () => {
    const bad = [
      '无',
      '- 无',
      '**无**',
      '无。',
      '无 —— Claude',
      '无（Codex）',
      '无 Claude',
      '已复审',
      '已复审 by Gemini',
      'N/A',
      'TODO',
      '待补',
      '<文件路径或链接>',
      '（键名或页面）',
      '',
    ]
    for (const value of bad) {
      const result = check(three('readings_unlock', value, '全部采纳'))
      assert.equal(result.code, 1, value)
      assert.match(result.message, new RegExp(`「${FIELDS[1]}」`), value)
      assert.doesNotMatch(result.message, new RegExp(`「${FIELDS[0]}」`), value)
    }
    // 整栏只写「无」再跟默认署名
    const result = check(
      section(['无', '', '🤖 Generated with [Claude Code](https://claude.com/claude-code)']),
    )
    assert.equal(result.code, 1)
    for (const name of FIELDS) assert.match(result.message, new RegExp(`缺少「${name}：」`))
  })

  it('只填一项失败，列出另外两项', () => {
    const result = check(section([`- ${FIELDS[0]}：readings_unlock`]))
    assert.equal(result.code, 1)
    assert.match(result.message, new RegExp(`缺少「${FIELDS[1]}：」`))
    assert.match(result.message, new RegExp(`缺少「${FIELDS[2]}：」`))
  })

  it('没改界面文字时这一栏写「无」或留空都通过', () => {
    const plain = repo({ 'docs/a.md': 'a\n' }, { 'docs/a.md': 'b\n' })
    for (const body of [noReview, '', `## ${SECTION_TITLE}\n- ${FIELDS[0]}：\n`])
      assert.equal(run({ cwd: plain, base: 'base', body }).code, 0)
  })

  it('命令行入口读环境变量，失败时退出码为 1', () => {
    const script = fileURLToPath(new URL('./check-pr-ui-text.mjs', import.meta.url))
    const bodyFile = join(cwd, 'body.md')
    writeFileSync(bodyFile, noReview)
    assert.throws(
      () =>
        execFileSync(process.execPath, [script], {
          cwd,
          env: { ...process.env, BASE_SHA: 'base', HEAD_SHA: 'HEAD', PR_BODY_FILE: bodyFile },
          stdio: 'pipe',
        }),
      (error) => error.status === 1 && /界面文字 Neon 复审/.test(String(error.stderr)),
    )
    writeFileSync(bodyFile, filled)
    execFileSync(process.execPath, [script], {
      cwd,
      env: { ...process.env, BASE_SHA: 'base', HEAD_SHA: 'HEAD', PR_BODY_FILE: bodyFile },
      stdio: 'pipe',
    })
  })
})

describe('辅助函数', () => {
  it('sectionBody 先去掉注释再找栏目', () => {
    assert.equal(sectionBody(`<!-- ## ${SECTION_TITLE}\n内容 -->`), null)
    assert.equal(sectionBody(`## ${SECTION_TITLE}\n<!-- 说明 -->\n\n## 验证`), '')
  })
  it('emptyReason 放过「没有未采纳项」这类实际说明', () => {
    assert.equal(emptyReason('全部采纳，没有未采纳项'), null)
    assert.equal(emptyReason('无未采纳项'), null)
    assert.equal(emptyReason('~/neon/out.txt'), null)
  })
})
