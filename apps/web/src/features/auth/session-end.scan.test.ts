import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { parseSync } from 'oxc-parser'
import { describe, expect, it } from 'vitest'

// 会话失效或封禁时，会话中间件以「转登录页的跳转」拒绝 server function。按钮里直接调用、又用 catch 显示
// 「失败，请重试」的写入会把跳转吃掉，页面既不跳登录也不说原因。静态扫描每一处调用「经会话中间件的 POST
// server function」的地方：包着它的 catch 必须把错误交给 sessionEndMessage（features/auth/session-end.ts）。
// 自己不接错误、只把写入交给别人调用的（如通知数据的 markRead）登记在 FORWARDS，引入它的文件逐个按同一规则查。
// 后台（features/admin）有自己的登录与提示，插件不在范围内。

const SRC = join(import.meta.dirname, '../..')
const SESSION_MIDDLEWARE = /\bwith(?:Session|RealSession|\w*Workspace|Entitlement)\b/

/**
 * 转手的写入：`<文件>#<不接错误的函数名>` → 谁来接错误。接收方按同一规则检查，不是写一句说明就放过。
 * `importers`：引入该文件的所有文件里对这个名字的调用；否则写接收方文件与它调用时用的名字。
 */
const FORWARDS: Record<string, 'importers' | { file: string; name: string }> = {
  'features/notifications/store.tsx#markRead': 'importers',
  'features/ai/subject-chat.tsx#start': { file: 'features/ai/chat-session.ts', name: 'start' },
  'features/readings/report-chat.tsx#start': { file: 'features/ai/chat-session.ts', name: 'start' },
  'features/ai/chat-session.ts#saveFeedback': 'importers',
  'features/ai/chat-thread.tsx#onChange': { file: 'features/ai/chat-extras.tsx', name: 'onChange' },
}

/** 没有按规则处理的调用 `<文件>#<写入>` 与原因；只许减少 */
const EXEMPT: Record<string, string> = {
  'features/readings/unlock-card.tsx#checkoutCustomer': '欠账：解锁详批的旧标签页处理另行修改',
  'features/readings/report-page.tsx#deleteReading': '欠账：删除报告没有失败提示的位置',
  'features/ai/chat-page.tsx#createConversation': '欠账：新建对话没有接住抛出的错误',
  'features/ai/chat-page.tsx#setConversationArchived': '欠账：归档对话没有接住抛出的错误',
  'features/ai/conversation-list.tsx#createConversation': '欠账：对话列表没有接住抛出的错误',
  'features/ai/conversation-list.tsx#renameConversation': '欠账：同上',
  'features/ai/conversation-list.tsx#setConversationArchived': '欠账：同上',
  'features/ai/chat-session.ts#getFollowUps': '回复后自动取推荐追问，不是使用者的操作，失败不提示',
  'features/ai/chat-session.ts#renameConversation': '首轮回复后自动起标题，不是使用者的操作',
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory())
      return ['paraglide', 'admin'].includes(name) ? [] : files(path)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

const sources = new Map(files(SRC).map((path) => [relative(SRC, path), readFileSync(path, 'utf8')]))

function parse(file: string, source: string) {
  const result = parseSync(file, source)
  if (result.errors.length > 0) throw new Error(`${file} 解析失败`)
  return result.program.body
}

/** 经会话中间件的 POST server function：`<文件>#<导出名>` */
const writes = new Set<string>()
for (const [file, source] of sources) {
  if (!source.includes('createServerFn')) continue
  for (const statement of parse(file, source)) {
    if (
      statement.type !== 'ExportNamedDeclaration' ||
      statement.declaration?.type !== 'VariableDeclaration'
    )
      continue
    for (const item of statement.declaration.declarations) {
      const text = source.slice(item.start, item.end)
      if (
        item.id.type === 'Identifier' &&
        text.includes("method: 'POST'") &&
        SESSION_MIDDLEWARE.test(text)
      )
        writes.add(`${file}#${item.id.name}`)
    }
  }
}

type Node = { type: string; start: number; end: number; [key: string]: unknown }
const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof (value as Node).type === 'string'

function walk(
  node: Node,
  visit: (node: Node, parents: readonly Node[]) => void,
  parents: Node[] = [],
) {
  visit(node, parents)
  for (const value of Object.values(node))
    for (const child of Array.isArray(value) ? value : [value])
      if (isNode(child)) walk(child, visit, [...parents, node])
}

/** 调用的名字：`save()`、`store.save()`、`this.#save()`、`(save as T)()` 都是 save */
function calledName(node: Node): string | undefined {
  if (node.type !== 'CallExpression') return undefined
  let callee = node.callee as Node
  while (['TSAsExpression', 'TSNonNullExpression', 'ParenthesizedExpression'].includes(callee.type))
    callee = callee.expression as Node
  const id = callee.type === 'MemberExpression' ? (callee.property as Node) : callee
  return id.type === 'Identifier' || id.type === 'PrivateIdentifier' ? String(id.name) : undefined
}

const callsSessionEnd = (node: Node) => {
  let found = false
  walk(node, (item) => {
    if (calledName(item) === 'sessionEndMessage') found = true
  })
  return found
}

const isFunction = (node: Node) =>
  ['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'].includes(node.type)

/** 本文件里 `name` 这个函数的第 `index` 个参数名（`const act = async (run) => …`） */
function paramName(body: readonly Node[], name: string, index: number): string | undefined {
  let found: string | undefined
  for (const statement of body)
    walk(statement, (node) => {
      const fn = node.type === 'VariableDeclarator' ? node.init : node
      if (!isNode(fn) || !isFunction(fn) || (node.id as Node | null)?.name !== name) return
      const param = (fn.params as Node[])[index]
      if (param?.type === 'Identifier') found = String(param.name)
    })
  return found
}

type Outcome = { handled: 'yes' | 'swallowed' | 'uncaught'; owner?: string; next?: string }

/**
 * 一次调用的错误归谁：包着它的 catch 或 `.catch()` 是否交给 sessionEndMessage；都没有时，`owner` 是所在函数的名字。
 * 写成 `act(() => save())` 时由 act 调用那个参数，`next` 为参数名，改查它。
 */
function resolveCall(body: readonly Node[], node: Node, parents: readonly Node[]): Outcome {
  let inner = node
  let crossed = false
  for (const parent of [...parents].reverse()) {
    if (parent.type === 'TryStatement' && parent.block === inner && isNode(parent.handler))
      return { handled: callsSessionEnd(parent.handler) ? 'yes' : 'swallowed' }
    if (
      inner.type === 'MemberExpression' &&
      parent.callee === inner &&
      calledName(parent) === 'catch'
    )
      return { handled: callsSessionEnd(parent) ? 'yes' : 'swallowed' }
    if (isFunction(inner) && parent.type === 'CallExpression') {
      const callee = parent.callee as Node
      const next =
        callee.type === 'Identifier'
          ? paramName(body, String(callee.name), (parent.arguments as Node[]).indexOf(inner))
          : undefined
      if (next) return { handled: 'uncaught', next }
    }
    // 函数的名字：`const save = () => …`（含 useCallback 包着的）、`function save`、`save() {}`、`onClick={() => …}`
    const id = (
      parent.type === 'FunctionDeclaration' || parent.type === 'VariableDeclarator'
        ? parent.id
        : (parent.key ?? (parent.type === 'JSXAttribute' ? parent.name : undefined))
    ) as Node | undefined
    // `const result = await hold(() => save())`：错误经 await 回到外面，result 不是函数名
    crossed = isFunction(inner) || (crossed && parent.type !== 'AwaitExpression')
    if (id && typeof id.name === 'string' && (isFunction(parent) || crossed))
      return { handled: 'uncaught', owner: id.name }
    inner = parent
  }
  return { handled: 'uncaught' }
}

/** 本文件对写入 `name` 的调用；自己不接错误的本地函数（`submit` 调 `save`）按同一规则继续往外查 */
function callsIn(file: string, source: string, name: string): Outcome[] {
  const body = parse(file, source) as unknown as Node[]
  const outcomes: Outcome[] = []
  const seen = new Set<string>()
  const pending = [name]
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    if (seen.has(current)) continue
    seen.add(current)
    for (const statement of body)
      walk(statement, (node, parents) => {
        if (calledName(node) !== current) return
        const outcome = resolveCall(body, node, parents)
        const next = outcome.next ?? outcome.owner
        if (outcome.handled === 'uncaught' && next && isCalled(body, next)) pending.push(next)
        else outcomes.push(outcome)
      })
  }
  return outcomes
}

const isCalled = (body: readonly Node[], name: string) => {
  let called = false
  for (const statement of body)
    walk(statement, (node) => {
      if (calledName(node) === name) called = true
    })
  return called
}

/** `file` 引入的、满足 `accept` 的名字（本地名） */
function importsOf(
  file: string,
  source: string,
  accept: (target: string, name: string) => boolean,
): string[] {
  return parse(file, source).flatMap((statement) =>
    statement.type === 'ImportDeclaration' && statement.source.value.startsWith('.')
      ? statement.specifiers.flatMap((item) =>
          item.type === 'ImportSpecifier' &&
          item.imported.type === 'Identifier' &&
          accept(join(dirname(file), statement.source.value), item.imported.name)
            ? [item.local.name]
            : [],
        )
      : [],
  )
}

/** 要查的 `<文件>` 与写入名字：直接引入的，加上经 FORWARDS 转手来的 */
const targets: { file: string; name: string; forward?: string }[] = []
for (const [file, source] of sources)
  for (const name of importsOf(file, source, (target, item) => writes.has(`${target}#${item}`)))
    targets.push({ file, name })
for (const [forward, to] of Object.entries(FORWARDS)) {
  const [from = '', name = ''] = forward.split('#')
  if (to !== 'importers') targets.push({ ...to, forward })
  else
    for (const [file, source] of sources)
      if (importsOf(file, source, (target) => target === from).length > 0)
        targets.push({ file, name, forward })
}

const calls = targets.flatMap(({ file, name, forward }) =>
  callsIn(file, sources.get(file) ?? '', name).map((outcome) => ({
    ...outcome,
    forward,
    key: `${file}#${name}`,
    via: `${file}#${outcome.owner}`,
  })),
)
const unhandled = calls.filter(
  (call) => call.handled !== 'yes' && !(call.handled === 'uncaught' && call.via in FORWARDS),
)

describe('写入按钮处理会话失效与封禁', () => {
  it('扫到直接调用的，也扫到转手的：铃铛、通知区、回复评分、开始对话', () => {
    expect([...writes]).toEqual(
      expect.arrayContaining([
        'features/deletion/deletion.functions.ts#removeAccount',
        'features/billing/signup.functions.ts#claimSignupBonus',
        'features/profiles/profiles.functions.ts#createBirthProfile',
        'features/billing/customer.functions.ts#checkoutCustomer',
      ]),
    )
    expect(calls.filter((call) => call.handled === 'yes').map((call) => call.key)).toEqual(
      expect.arrayContaining([
        'features/deletion/deletion-section.tsx#removeAccount',
        'features/profiles/profiles-page.tsx#deleteBirthProfile',
        'routes/app/$slug/billing.tsx#checkoutCustomer',
        'features/notifications/center.tsx#markRead',
        'features/notifications/bell.tsx#markRead',
        'features/ai/chat-extras.tsx#onChange',
        'features/ai/chat-session.ts#start',
      ]),
    )
  })

  it('每处写入的 catch 都把错误交给 sessionEndMessage', () => {
    expect(
      [
        ...new Set(
          unhandled
            .filter((call) => !(call.key in EXEMPT))
            .map((call) => `${call.key}（${call.handled}，在 ${call.owner ?? 'catch'}）`),
        ),
      ],
      'catch 里先调用 sessionEndMessage(error, pageLocale)：会话失效时转登录页并在登录后回到本页，封禁时返回封禁提示；' +
        '返回 null 才显示自己的失败提示（features/auth/session-end.ts）。函数自己不接错误、交给别的文件调用的，登记到 FORWARDS',
    ).toEqual([])
  })

  it('FORWARDS 与 EXEMPT 没有过期的登记，转手的写入都找得到接收方', () => {
    const uncaught = new Set(calls.filter((c) => c.handled === 'uncaught').map((c) => c.via))
    expect(
      Object.keys(FORWARDS).filter((key) => !uncaught.has(key)),
      '从 FORWARDS 里删掉',
    ).toEqual([])
    expect(
      Object.keys(FORWARDS).filter((key) => !calls.some((call) => call.forward === key)),
      '接收方没有调用这个名字，改正 FORWARDS',
    ).toEqual([])
    expect(
      Object.keys(EXEMPT).filter((key) => !unhandled.some((call) => call.key === key)),
      '从 EXEMPT 里删掉',
    ).toEqual([])
  })
})
