import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SECTION_TITLE, sectionBody, uiTextChanges, uiTextProblem } from './check-pr-ui-text.mjs'

const filled = `## 做了什么\n改文案\n\n## ${SECTION_TITLE}\n- 改了 readings_unlock_note\n- Neon 原始意见：~/neon/out.txt\n- 全部采纳\n\n## 验证\n通过`

describe('uiTextChanges', () => {
  it('文案、翻译和邮件文案整份算界面文字', () => {
    assert.deepEqual(
      uiTextChanges([
        'apps/web/messages/ko/billing.json',
        'plugins/admin-mcp/messages/en/admin-mcp.json',
        'packages/email/src/messages.ts',
        'packages/billing/src/signup.ts',
        'docs/ci.md',
      ]),
      [
        'apps/web/messages/ko/billing.json',
        'packages/email/src/messages.ts',
        'plugins/admin-mcp/messages/en/admin-mcp.json',
      ],
    )
  })
  it('页面组件只看新增行里的显示文字，忽略测试、注释和纯代码', () => {
    const diff = [
      '+++ b/apps/web/src/features/x/card.tsx',
      '+      <p className="m-0">Free reading</p>',
      '+++ b/apps/web/src/features/x/plain.tsx',
      '+  const value = compute(a, b)',
      '+      <p>{m.readings_unlock_note()}</p>',
      '+  // 中文注释不算',
      '+++ b/apps/web/src/features/x/props.tsx',
      '+    <input placeholder="生年月日" />',
      '+++ b/apps/web/src/features/x/card.test.tsx',
      '+      <p>Only in a test</p>',
    ].join('\n')
    assert.deepEqual(uiTextChanges([], diff), [
      'apps/web/src/features/x/card.tsx',
      'apps/web/src/features/x/props.tsx',
    ])
  })
})

describe('sectionBody', () => {
  it('取这一栏到下一个标题之间的正文，去掉模板注释', () => {
    assert.match(sectionBody(filled) ?? '', /Neon 原始意见/)
    assert.equal(sectionBody(`## ${SECTION_TITLE}\n<!-- 填写说明 -->\n\n## 验证`), '')
    assert.equal(sectionBody('## 做了什么\n内容'), null)
  })
})

describe('uiTextProblem', () => {
  const files = ['apps/web/messages/en/readings.json']
  it('没改界面文字不检查', () => assert.equal(uiTextProblem('', []), null))
  it('改了界面文字且填写完整时通过', () => assert.equal(uiTextProblem(filled, files), null))
  it('缺这一栏、只有模板占位、写「无」、没写 Neon 原始意见都失败，并说明怎么补', () => {
    for (const body of [
      '## 做了什么\n改文案',
      `## ${SECTION_TITLE}\n<!-- 改了哪些界面文字 -->\n`,
      `## ${SECTION_TITLE}\n无\n`,
      `## ${SECTION_TITLE}\n改了 readings_unlock_note，全部采纳\n`,
    ]) {
      const problem = uiTextProblem(body, files)
      assert.ok(problem, body)
      assert.match(problem, /apps\/web\/messages\/en\/readings\.json/)
      assert.match(problem, /pull_request_template\.md/)
    }
  })
})
