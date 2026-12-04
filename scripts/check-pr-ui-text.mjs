#!/usr/bin/env node
// 界面文字改动要在合并请求说明里填「界面文字 Neon 复审」一栏（规则见 AGENTS.md「编码与配置」）。
// 改到界面文字而这一栏的三项没有写实际内容时失败。
// 由 .github/workflows/pr-ui-text.yml 在合并请求新建、编辑说明、推新提交时运行；本地可用
//   PR_BODY_FILE=说明.md BASE_SHA=origin/main HEAD_SHA=HEAD node scripts/check-pr-ui-text.mjs
//
// 判断分三类文件（测试文件都不算）：
// 1. 纯文案文件（翻译 JSON、邮件文案）：按路径，改了就算；
// 2. 文案模块（copy.ts、labels.ts、copy/ 目录等）：比较改动前后的字符串字面量与 m.xxx() 键；
// 3. 页面组件（.tsx）：比较 JSX 文字、可读属性（aria-label、placeholder、title、alt、label 等）与 m.xxx() 键。
// 2、3 类按差异块比较：同一块里改动前后的文字值与出现次数相同（只改逻辑或排版）就放行。
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isMain } from './lib/is-main.mjs'

export const SECTION_TITLE = '界面文字 Neon 复审'
/** 这一栏的三项固定字段，顺序即模板顺序 */
export const FIELDS = ['改了哪些界面文字', 'Neon 原始意见', '采纳与不采纳']

const SRC_ROOT = '(?:apps/web/src|plugins/[^/]+/src|packages/ui/src|packages/email/src)/'
/** 整个文件都算界面文字的路径 */
const TEXT_FILES = [
  /^apps\/web\/messages\/[^/]+\/[^/]+\.json$/,
  /^plugins\/[^/]+\/messages\/[^/]+\/[^/]+\.json$/,
  /^packages\/email\/src\/messages\.ts$/,
]
/** 文案模块：文件名为 copy / labels / text（或以 -copy、-labels 结尾），或在 copy/ 目录下 */
const COPY_MODULE = new RegExp(
  `^${SRC_ROOT}(?:.+/)?(?:(?:[\\w-]+-)?(?:copy|labels)|text|copy/[^/]+)\\.ts$`,
)
const COMPONENT = new RegExp(`^${SRC_ROOT}.+\\.tsx$`)
const TEST_FILE = /(\.test\.|\.spec\.|(^|\/)e2e\/|(^|\/)test\/|__snapshots__)/

const LETTER = /[\p{L}]/u
const CJK = /[぀-ヿ㐀-鿿가-힯豈-﫿]/
/** 承载可读文字的属性或对象键：aria-label、placeholder、alt，以及以 label / title / text 等结尾的名字 */
const TEXT_NAME =
  /(?:^|[^\w-])((?:aria-(?:label|description|roledescription|valuetext|placeholder))|alt|[\w-]*(?:label|title|text|placeholder|description|caption|tooltip|hint|heading|message))\s*(?:=\s*\{?|:)\s*$/i
const M_KEY = /\bm\.([A-Za-z_$][\w$]*)\s*\(|\bm\[\s*['"]([^'"]+)['"]\s*\]\s*\(/g
const KEYWORD =
  /^(?:import|export|return|const|let|var|if|else|for|while|switch|case|default|break|continue|throw|type|interface|function|async|await|new|yield|typeof|keyof|satisfies|as|from|extends|implements|declare|enum|namespace|readonly|private|public|protected|static|try|catch|finally|do|void|delete|in|of)(?:\s|$)/

export function fileKind(file) {
  if (TEST_FILE.test(file)) return null
  if (TEXT_FILES.some((pattern) => pattern.test(file))) return 'text'
  if (COPY_MODULE.test(file)) return 'copy'
  if (COMPONENT.test(file)) return 'component'
  return null
}

/** 把一行拆成代码与字符串字面量；行尾 // 注释丢掉。只看单行，跨行模板字符串按代码处理 */
function scanLine(line) {
  const strings = []
  let code = ''
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '/' && line[i + 1] === '/') break
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1
      let value = ''
      while (j < line.length && line[j] !== ch) {
        if (line[j] === '\\') j++
        else if (ch === '`' && line[j] === '$' && line[j + 1] === '{') {
          // 模板字符串里的 ${…}（可嵌套）是代码，整段跳过
          let depth = 0
          for (; j < line.length; j++) {
            if (line[j] === '{') depth++
            else if (line[j] === '}' && --depth === 0) break
          }
          value += ' '
          j++
          continue
        }
        value += line[j] ?? ''
        j++
      }
      if (j >= line.length) {
        // 没闭合：多半是 JSX 文字里的撇号（Don't），按普通字符处理
        code += ch
        continue
      }
      strings.push({
        value,
        before: code,
      })
      code += ch === '`' ? '``' : '""'
      i = j
      continue
    }
    code += ch
  }
  return { code, strings }
}

/**
 * 字符串值像不像给人看的文字。排除：样式类名（m-0 text-caption）、小写短标识（h1、life-path、ai.model.）、
 * 路径与网址、少于两个字母的拉丁片段。
 */
function isTextValue(raw) {
  const value = clean(raw)
  if (!hasLetters(value)) return false
  if (CJK.test(value)) return true
  if ((value.match(/\p{L}/gu) ?? []).length < 2) return false
  if (/^(?:\.{0,2}\/|#|@|node:|https?:|mailto:)/.test(value)) return false
  const tokens = value.split(' ')
  if (
    tokens.every((token) => /^[a-z0-9:\-/[\].!%]+$/.test(token)) &&
    tokens.some((token) => /[-:]/.test(token))
  )
    return false
  if (/^[a-z][a-z0-9]*(?:[-_.][a-z0-9]*)+$|^[a-z]+\d+$/.test(value)) return false
  return true
}

/** 同一侧的行里哪些在块注释（/* … *\/、{/* … *\/}）中；差异块从注释中间开始时，见到 *\/ 就把前面的行都算注释 */
function commentLines(side) {
  const flags = side.map(() => false)
  let inside = false
  side.forEach(({ text }, index) => {
    const trimmed = text.trim()
    if (inside) {
      flags[index] = true
      if (trimmed.includes('*/')) inside = false
      return
    }
    const open = trimmed.search(/\/\*/)
    const close = trimmed.lastIndexOf('*/')
    if (close !== -1 && (open === -1 || close < open)) {
      for (let i = 0; i <= index; i++) flags[i] = true
      return
    }
    if (open === -1) return
    if (/^\{?$/.test(trimmed.slice(0, open).trim())) flags[index] = true
    if (close < open + 2) inside = true
  })
  return flags
}

const isComment = (trimmed) => /^(\/\/|\/\*|\*|\{\/\*)/.test(trimmed)
const hasLetters = (text) => LETTER.test(text)
const clean = (text) => text.replace(/\s+/g, ' ').trim()

/** 一行里 m.xxx() 用到的文案键 */
function messageKeys(code) {
  return [...code.matchAll(M_KEY)].map((match) => `m.${match[1] ?? match[2]}`)
}

/** 像 JSX 文字的片段：有字母，没有代码符号 */
function looksLikeText(text) {
  const t = clean(text)
  if (!hasLetters(t) || !/^[\p{L}\p{N}\u2000-\uffff]/u.test(t)) return false
  if (/[{};=`"]|&&|\|\||=>|\?\?|\w[([]|\s[?:]$/.test(t)) return false
  // 括号不成对（多半是代码片段 b)）也不算
  if ((t.match(/\(/g) ?? []).length !== (t.match(/\)/g) ?? []).length) return false
  return true
}

/** 单独一行的 JSX 文字（<p>\n  文字\n</p>）；prev / next 为同一侧相邻行 */
function standaloneText(code, prev, next) {
  const t = clean(code)
  if (!looksLikeText(t) || /[<>]/.test(t)) return null
  if (KEYWORD.test(t) || /^[.?:|&+\-*/!@#[\]()]/.test(t) || /[,([]$/.test(t)) return null
  // 小写开头的 name: Type、name?: Type 是属性或类型注解
  if (/^[a-z_$][\w$]*\??:/.test(t)) return null
  if (/'/.test(t.replace(/(?<=\p{L})'(?=\p{L})/gu, ''))) return null
  const tokens = t.split(' ')
  if (CJK.test(t) || tokens.length > 1) return t
  // 单个词要有 JSX 上下文：上一行以标签结束，或下一行是标签或表达式
  const p = clean(prev ?? '')
  const n = clean(next ?? '')
  if ((p.endsWith('>') && !p.endsWith('=>')) || n.startsWith('<') || n.startsWith('{')) return t
  return null
}

/** 页面组件一行里的界面文字值 */
function componentValues(line, prev, next) {
  const trimmed = line.trim()
  if (!trimmed || isComment(trimmed)) return []
  const { code, strings } = scanLine(line)
  const values = messageKeys(code)
  for (const { value, before } of strings) {
    if (isTextValue(value) && TEXT_NAME.test(before)) values.push(clean(value))
  }
  // 字符串已替换成 ""，再找 JSX 文字：标签后的 >文字< 或 >文字（行尾），以及行首的 文字</
  const jsx = []
  for (const match of code.matchAll(/(?<![=-])>([^<>{}]+)(?=<|$)/g)) {
    const before = code.slice(0, match.index)
    // > 要是标签的结尾（同一行有 <Tag 或 </Tag，或 > 在行首），排除 a > b 之类的比较
    if (/<\/?[A-Za-z][\w.:-]*[^<>]*$/.test(before) || /^\s*$/.test(before)) jsx.push(match[1])
  }
  const lead = code.match(/^([^<>{}]+)<\//)
  if (lead) jsx.push(lead[1])
  for (const text of jsx) if (looksLikeText(text) && isTextValue(text)) values.push(clean(text))
  if (jsx.length === 0 && !/[<>]/.test(code)) {
    const text = standaloneText(code, prev, next)
    if (text && isTextValue(text)) values.push(text)
  }
  return values
}

/** 文案模块一行里的界面文字值：所有带字母的字符串与 m.xxx() 键 */
function copyValues(line) {
  const trimmed = line.trim()
  if (!trimmed || isComment(trimmed)) return []
  const { code, strings } = scanLine(line)
  return [
    ...messageKeys(code),
    ...strings
      .map(({ value }) => clean(value))
      // 小写单词与短标识（键名、case、类型联合里的 'blacklisted'）是代码，不是文字
      .filter((value) => isTextValue(value) && !/^[a-z][\w-]*$/.test(value)),
  ]
}

/** git 对特殊路径加引号并转义（"b/\346\226\207.tsx"），这里还原 */
function unquotePath(raw) {
  if (!raw.startsWith('"')) return raw
  const bytes = []
  const body = raw.slice(1, -1)
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== '\\') {
      bytes.push(...Buffer.from(body[i]))
      continue
    }
    const next = body[++i]
    if (/[0-7]/.test(next)) {
      bytes.push(Number.parseInt(body.slice(i, i + 3), 8))
      i += 2
    } else bytes.push({ n: 10, t: 9, r: 13, '"': 34, '\\': 92 }[next] ?? next.charCodeAt(0))
  }
  return Buffer.from(bytes).toString('utf8')
}

function headerPath(line) {
  const raw = line.slice(4).replace(/\t$/, '')
  if (raw === '/dev/null') return null
  return unquotePath(raw).replace(/^[ab]\//, '')
}

function countValues(values) {
  const counts = new Map()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return counts
}

/** 两侧文字值的差异；相同时为 null */
function valueDiff(before, after) {
  const a = countValues(before)
  const b = countValues(after)
  const removed = []
  const added = []
  for (const [value, count] of a)
    for (let i = b.get(value) ?? 0; i < count; i++) removed.push(value)
  for (const [value, count] of b) for (let i = a.get(value) ?? 0; i < count; i++) added.push(value)
  return removed.length || added.length ? { removed, added } : null
}

/** 解析带上下文的统一差异，逐块比较改动前后的界面文字值 */
function hunkChanges(patch) {
  const changes = new Map()
  let file = null
  let oldFile = null
  let hunk = null
  const finish = () => {
    if (!hunk || !file) return
    const kind = fileKind(file)
    if (kind !== 'copy' && kind !== 'component') return
    const collect = (side, mark) => {
      const values = []
      const comment = commentLines(side)
      side.forEach((entry, index) => {
        if (entry.mark !== mark || comment[index]) return
        values.push(
          ...(kind === 'copy'
            ? copyValues(entry.text)
            : componentValues(entry.text, side[index - 1]?.text, side[index + 1]?.text)),
        )
      })
      return values
    }
    const diff = valueDiff(collect(hunk.old, '-'), collect(hunk.new, '+'))
    if (!diff) return
    const merged = changes.get(file) ?? { removed: [], added: [] }
    merged.removed.push(...diff.removed)
    merged.added.push(...diff.added)
    changes.set(file, merged)
  }
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      finish()
      hunk = null
      file = null
      oldFile = null
    } else if (!hunk && line.startsWith('--- ')) oldFile = headerPath(line)
    else if (!hunk && line.startsWith('+++ ')) file = headerPath(line) ?? oldFile
    else if (line.startsWith('@@')) {
      finish()
      hunk = { old: [], new: [] }
    } else if (hunk) {
      const mark = line[0]
      const text = line.slice(1)
      if (mark === ' ') {
        hunk.old.push({ mark, text })
        hunk.new.push({ mark, text })
      } else if (mark === '-') hunk.old.push({ mark, text })
      else if (mark === '+') hunk.new.push({ mark, text })
    }
  }
  finish()
  return changes
}

/**
 * 改动里涉及界面文字的文件。
 * @param {string[]} files `git diff --name-only -z --no-renames` 的文件清单
 * @param {string} patch `git diff -U3 -M` 的统一差异（页面组件与文案模块）
 * @returns {{ file: string, removed: string[], added: string[] }[]}
 */
export function uiTextChanges(files, patch = '') {
  const result = new Map()
  for (const file of files)
    if (fileKind(file) === 'text') result.set(file, { file, removed: [], added: [] })
  for (const [file, diff] of hunkChanges(patch)) result.set(file, { file, ...diff })
  return [...result.values()].sort((a, b) => (a.file < b.file ? -1 : 1))
}

function git(args, cwd) {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
}

/** 读真实 git 差异，返回涉及界面文字的文件 */
export function collectUiTextChanges({ base, head = 'HEAD', cwd }) {
  const range = `${base}...${head}`
  const files = git(['diff', '--name-only', '-z', '--no-renames', range], cwd)
    .split('\0')
    .filter(Boolean)
  const scoped = files.filter((file) => {
    const kind = fileKind(file)
    return kind === 'copy' || kind === 'component'
  })
  const patch = scoped.length
    ? git(['diff', '--no-color', '--no-ext-diff', '-U3', '-M', range, '--', '*.ts', '*.tsx'], cwd)
    : ''
  return uiTextChanges(files, patch)
}

/** 去掉 HTML 注释（含没闭合的）与围栏代码块，只留页面上看得到的正文 */
function visibleBody(body) {
  return (body ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm, '')
}

/** 说明里这一栏的可见正文；没有可见的这一栏时为 null */
export function sectionBody(body) {
  const lines = visibleBody(body).split('\n')
  const start = lines.findIndex(
    (line) => /^ {0,3}#{1,6}\s/.test(line) && line.includes(SECTION_TITLE),
  )
  if (start === -1) return null
  const rest = []
  for (const line of lines.slice(start + 1)) {
    if (/^ {0,3}#{1,6}\s/.test(line)) break
    rest.push(line)
  }
  return rest.join('\n').trim()
}

const FIELD_LINE = new RegExp(
  `^\\s*(?:[-*+]\\s+)?(?:\\*\\*|__)?(${FIELDS.map((name) => name.replace(/^Neon /, '(?:Neon\\s*)?').replace(/ /g, '\\s*')).join('|')})(?:\\*\\*|__)?\\s*[:：](?:\\*\\*|__)?\\s*(.*)$`,
  'i',
)
const SIGNATURE = /generated with|co-authored-by|🤖/i

/** 这一栏里三项各自的填写内容；没有这一项时不在结果里 */
export function sectionFields(section) {
  const fields = new Map()
  const key = (name) => name.replace(/^neon/i, '').replace(/\s/g, '').toLowerCase()
  let current = null
  let previousBlank = false
  for (const line of (section ?? '').split('\n')) {
    const match = line.match(FIELD_LINE)
    if (match) {
      const name = FIELDS.find((field) => key(field) === key(match[1]))
      current = fields.has(name) ? null : name
      if (current) fields.set(current, [match[2]])
      previousBlank = false
      continue
    }
    const blank = line.trim() === ''
    // 续行：缩进的子项、空行，或紧接着的非列表行；空行之后顶格的新段落（如末尾署名）不算这一项
    const continues =
      blank || /^\s/.test(line) || (!previousBlank && !/^(?:[-*+]|\d+[.)])\s/.test(line))
    if (current && continues) fields.get(current).push(line)
    else current = null
    previousBlank = blank
  }
  return new Map(
    [...fields].map(([name, lines]) => [
      name,
      lines
        .filter((line) => !SIGNATURE.test(line))
        .join('\n')
        .trim(),
    ]),
  )
}

/** 去掉 Markdown 记号后的纯文字 */
function plain(value) {
  return value
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1 ')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const PLACEHOLDERS = new Set(
  [
    '无',
    '没有',
    '暂无',
    '空',
    '略',
    '同上',
    '见上',
    '见上文',
    '见下',
    '已复审',
    '已审',
    '已审核',
    '已检查',
    '已确认',
    '已完成',
    '已处理',
    '已采纳',
    '完成',
    '通过',
    '待补',
    '待填',
    '待定',
    '待补充',
    '稍后补',
    '稍后补充',
    '无改动',
    '无修改',
    '无变化',
    '没有改动',
    '没改',
    '无意见',
    'none',
    'na',
    'nil',
    'no',
    'null',
    'todo',
    'tbd',
    'wip',
    'ok',
    'done',
    'yes',
    'xxx',
  ].map((word) => word.toLowerCase()),
)
const NEGATION = /^(?:无|没有|暂无|none|n\/a|nil)(?=$|[\s,，。.;；:：、\-—–~·|/（(!！])/i
const coreOf = (text) => text.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase()

/** 去掉末尾的署名：「无 —— Claude」「无（某某）」「已复审 by Codex」 */
function stripSignature(text) {
  return text
    .replace(/(?<=\S)\s*(?:—{1,2}|–{1,2})\s*\S.{0,30}$/u, '')
    .replace(/(?<=\S)\s+(?:~+|-{1,2})\s+\S.{0,30}$/u, '')
    .replace(/(?<=\S)\s*[（(][^（()）]{1,20}[)）]$/u, '')
    .replace(/(?<=\S)\s*(?:by|署名|签名|复审人)[:：]?\s*\S.{0,30}$/iu, '')
    .trim()
}

/** 填写值有没有实际内容；没有时返回原因 */
export function emptyReason(value) {
  const text = plain(value)
  if (!coreOf(text)) return '是空的'
  const stripped = stripSignature(text)
  const core = coreOf(stripped)
  if (!core || PLACEHOLDERS.has(core)) return `只写了「${text}」`
  if (/^[<[{（(【「].*[>\]}）)】」]$/.test(stripped) && !/https?:|\//.test(stripped))
    return `还是占位「${text}」`
  const negation = stripped.match(NEGATION)
  if (negation) {
    const rest = stripped.slice(negation[0].length).replace(/^[\s\p{P}\p{S}]+/u, '')
    // 「无」后只跟一个英文名字（无 Claude）也算只写了署名
    if (!coreOf(rest) || /^[A-Z][\w.@-]*(?:\s[A-Z][\w.@-]*)?$/.test(rest))
      return `只写了「${text}」`
  }
  return null
}

const HOW = [
  `在合并请求说明的「## ${SECTION_TITLE}」一栏（模板 .github/pull_request_template.md 已带）把三项都写上实际内容：`,
  `  - ${FIELDS[0]}：键名、页面或改前改后的文字；`,
  `  - ${FIELDS[1]}：Gemini 4 Neon 原始意见的文件路径、链接或原文；`,
  `  - ${FIELDS[2]}：采纳了哪些，不采纳的写理由；全部采纳就写「全部采纳，没有未采纳项」。`,
  '「无」「已复审」、模板占位、只写署名都不算填写；写在 HTML 注释（<!-- -->）里的内容页面上看不到，也不算。',
  '复审做法见 AGENTS.md「编码与配置」的界面文字一条。保存说明后这个检查会自动重跑，不用再推提交。',
].join('\n')

function describeChange({ file, removed, added }) {
  const quote = (values) =>
    values
      .slice(0, 3)
      .map((value) => `「${value.length > 40 ? `${value.slice(0, 40)}…` : value}」`)
      .join('')
  const parts = []
  if (added.length)
    parts.push(`新增${quote(added)}${added.length > 3 ? ` 等 ${added.length} 处` : ''}`)
  if (removed.length)
    parts.push(`删去${quote(removed)}${removed.length > 3 ? ` 等 ${removed.length} 处` : ''}`)
  return `  - ${file}${parts.length ? `（${parts.join('，')}）` : ''}`
}

/** 返回要报给作者的问题；没有问题时为 null */
export function uiTextProblem(body, changes) {
  if (changes.length === 0) return null
  const list = `改到界面文字的文件：\n${changes.map(describeChange).join('\n')}`
  const section = sectionBody(body)
  if (section === null)
    return `这个合并请求改了界面文字，但说明里看不到「${SECTION_TITLE}」一栏（写在 HTML 注释里的不算）。\n${list}\n${HOW}`
  const fields = sectionFields(section)
  const issues = FIELDS.flatMap((name) => {
    if (!fields.has(name)) return [`  - 缺少「${name}：」这一项`]
    const reason = emptyReason(fields.get(name))
    return reason ? [`  - 「${name}」${reason}`] : []
  })
  if (issues.length === 0) return null
  return `这个合并请求改了界面文字，「${SECTION_TITLE}」一栏还没填好：\n${issues.join('\n')}\n${list}\n${HOW}`
}

/** 跑一次检查；返回退出码与要打印的文字 */
export function run({ base, head = 'HEAD', cwd, body }) {
  const changes = collectUiTextChanges({ base, head, cwd })
  const problem = uiTextProblem(body, changes)
  if (problem) return { code: 1, message: problem, changes }
  return {
    code: 0,
    message: changes.length
      ? `check-pr-ui-text：改了 ${changes.length} 个界面文字文件，「${SECTION_TITLE}」一栏三项已填写`
      : 'check-pr-ui-text：没有改界面文字',
    changes,
  }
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
  const result = run({ base, head, body: readFileSync(bodyFile, 'utf8') })
  if (result.code) console.error(result.message)
  else console.log(result.message)
  process.exit(result.code)
}
