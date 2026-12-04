#!/usr/bin/env node
// 界面文字改动要在合并请求说明里填「界面文字 Neon 复审」一栏（主人 12-04 定，规则见 AGENTS.md「编码与配置」）。
// 改到界面文字（文案与翻译文件、邮件文案、页面组件里新加的显示文字）而这一栏没填或仍是模板占位时失败。
// 由 .github/workflows/pr-ui-text.yml 在合并请求新建、编辑说明、推新提交时运行；本地可用
//   PR_BODY_FILE=说明.md BASE_SHA=origin/main HEAD_SHA=HEAD node scripts/check-pr-ui-text.mjs
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isMain } from './lib/is-main.mjs'

export const SECTION_TITLE = '界面文字 Neon 复审'

/** 整个文件都算界面文字的路径 */
const TEXT_FILES = [
  /^apps\/web\/messages\/[^/]+\/[^/]+\.json$/,
  /^plugins\/[^/]+\/messages\/[^/]+\/[^/]+\.json$/,
  /^packages\/email\/src\/messages\.ts$/,
]
/** 页面组件：只看新增行里的显示文字 */
const COMPONENT = /^(apps\/web\/src|plugins\/[^/]+\/src|packages\/ui\/src)\/.+\.tsx$/
const TEST_FILE = /(\.test\.|\.spec\.|\/e2e\/|__snapshots__)/
// JSX 文本节点（> 文字 <）或常见显示属性里的字面量，至少两个字母或中日韩字符
const LETTERS = '[A-Za-z\\u3040-\\u30ff\\u3400-\\u9fff\\uac00-\\ud7af]{2,}'
const JSX_TEXT = new RegExp(`>[^<>{}]*${LETTERS}[^<>{}]*<`)
const TEXT_PROP = new RegExp(
  `\\b(?:title|label|placeholder|aria-label|alt|description)=["'][^"']*${LETTERS}`,
)

/** 改动里涉及界面文字的文件；diff 为 `git diff -U0` 的输出 */
export function uiTextChanges(files, diff = '') {
  const changed = new Set(files.filter((file) => TEXT_FILES.some((pattern) => pattern.test(file))))
  let current = ''
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) current = line.replace(/^\+\+\+ (b\/)?/, '')
    else if (
      line.startsWith('+') &&
      COMPONENT.test(current) &&
      !TEST_FILE.test(current) &&
      !/^\+\s*(\/\/|\*|\/\*)/.test(line) &&
      (JSX_TEXT.test(line) || TEXT_PROP.test(line))
    )
      changed.add(current)
  }
  return [...changed].sort()
}

/** 说明里这一栏的正文（去掉 HTML 注释与空行）；没有这一栏时为 null */
export function sectionBody(body) {
  const lines = (body ?? '').replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex((line) => /^#{2,3}\s/.test(line) && line.includes(SECTION_TITLE))
  if (start === -1) return null
  const rest = []
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,3}\s/.test(line)) break
    rest.push(line)
  }
  return rest
    .join('\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim()
}

/** 返回要报给作者的问题；没有问题时为 null */
export function uiTextProblem(body, changedFiles) {
  if (changedFiles.length === 0) return null
  const section = sectionBody(body)
  const list = changedFiles.map((file) => `  - ${file}`).join('\n')
  const how = [
    `在合并请求说明里加一节「## ${SECTION_TITLE}」（模板 .github/pull_request_template.md 已带），写清三件事：`,
    '  1. 改了哪些界面文字（键名或页面）；',
    '  2. Gemini 4 Neon 的原始意见放在哪（文件路径或链接）；',
    '  3. 采纳了哪些、不采纳的理由。',
    '复审做法见 AGENTS.md「编码与配置」的界面文字一条。改完说明后这个检查会自动重跑。',
  ].join('\n')
  if (section === null)
    return `这个合并请求改了界面文字，但说明里没有「${SECTION_TITLE}」一栏：\n${list}\n${how}`
  if (section === '' || /^无[。.]?$/.test(section))
    return `这个合并请求改了界面文字，「${SECTION_TITLE}」一栏却是空的或写了「无」：\n${list}\n${how}`
  if (!/neon/i.test(section))
    return `「${SECTION_TITLE}」一栏没有写 Neon 的原始意见在哪：\n${list}\n${how}`
  return null
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

if (isMain(import.meta.url)) {
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: 只由 pr-ui-text.yml 或本地手动传入，不经 Turbo。
  const base = process.env.BASE_SHA
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: 同上。
  const head = process.env.HEAD_SHA ?? 'HEAD'
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: 同上。
  const bodyFile = process.env.PR_BODY_FILE
  if (!base || !bodyFile) {
    console.error('check-pr-ui-text：需要 BASE_SHA 与 PR_BODY_FILE（合并请求说明的文件）')
    process.exit(2)
  }
  const range = `${base}...${head}`
  const files = git(['diff', '--name-only', range]).split('\n').filter(Boolean)
  const diff = git(['diff', '-U0', range, '--', '*.tsx'])
  const changed = uiTextChanges(files, diff)
  const problem = uiTextProblem(readFileSync(bodyFile, 'utf8'), changed)
  if (problem) {
    console.error(problem)
    process.exit(1)
  }
  console.log(
    changed.length
      ? `check-pr-ui-text：改了 ${changed.length} 个界面文字文件，「${SECTION_TITLE}」一栏已填写`
      : 'check-pr-ui-text：没有改界面文字',
  )
}
