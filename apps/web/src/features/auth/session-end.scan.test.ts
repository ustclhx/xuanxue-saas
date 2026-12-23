import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { parseSync } from 'oxc-parser'
import { describe, expect, it } from 'vitest'

// 会话失效或封禁时，会话中间件以「转登录页的跳转」拒绝 server function；换账号时 withAccountUser 抛 409。
// 按钮里直接调用、又用 catch 显示「失败，请重试」的写入会把跳转或换号错误吃掉，页面既不跳登录也不说原因。
// 静态扫描每一处调用「经会话/账号中间件的 POST server function」的地方：包着它的 catch 必须经同作用域 await
// 且未被 void 丢弃，并把错误交给 sessionEndMessage（features/auth/session-end.ts）。
// 自己不接错误、只把写入交给别人调用的（如通知数据的 markRead）登记在 FORWARDS，引入它的文件逐个按同一规则查。
// 后台（features/admin）有自己的登录与提示，插件不在范围内。

const SRC = join(import.meta.dirname, '../..')
const SESSION_MIDDLEWARE = /\bwith(?:Session|RealSession|AccountUser|\w*Workspace|Entitlement)\b/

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

/** 经会话/账号中间件的 POST server function：`<文件>#<导出名>` */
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

function unwrap(node: Node): Node {
  let current = node
  while (
    ['TSAsExpression', 'TSNonNullExpression', 'ParenthesizedExpression'].includes(current.type)
  )
    current = current.expression as Node
  return current
}

/** 从字符串字面量或无插值模板字面量提取静态字符串 */
function staticString(node: Node | undefined): string | undefined {
  if (!node) return undefined
  const target = unwrap(node)
  if (target.type === 'Literal' && typeof target.value === 'string') return target.value
  if (
    target.type === 'TemplateLiteral' &&
    Array.isArray(target.expressions) &&
    target.expressions.length === 0 &&
    Array.isArray(target.quasis) &&
    target.quasis.length === 1
  ) {
    const quasi = target.quasis[0] as { value?: { cooked?: string | null; raw?: string } }
    return quasi?.value?.cooked ?? quasi?.value?.raw
  }
  return undefined
}

/** 成员访问的静态属性名：支持 `obj.foo`、`obj.#foo`、`obj['foo']`、`` obj[`foo`] `` */
function memberPropertyName(member: Node): string | undefined {
  if (member.type !== 'MemberExpression') return undefined
  const prop = member.property as Node | undefined
  if (!prop) return undefined
  if (!member.computed)
    return prop.type === 'Identifier' || prop.type === 'PrivateIdentifier'
      ? String(prop.name)
      : undefined
  return staticString(prop)
}

/** 是否为 `Promise.<method>(...)` 调用（兼容点号与字符串字面量下标） */
function isPromiseMethod(node: Node, methods: readonly string[]): boolean {
  if (node.type !== 'CallExpression') return false
  const callee = unwrap(node.callee as Node)
  if (callee.type !== 'MemberExpression') return false
  const obj = unwrap(callee.object as Node)
  const prop = memberPropertyName(callee)
  return (
    obj.type === 'Identifier' &&
    obj.name === 'Promise' &&
    prop !== undefined &&
    methods.includes(prop)
  )
}

/** `.then(onFulfilled, onRejected)` 带真实 onRejected 回调时返回该节点（否则 rejection 继续向外传播） */
function thenRejectionHandler(call: Node): Node | undefined {
  if (call.type !== 'CallExpression' || calledName(call) !== 'then') return undefined
  const second = (call.arguments as Node[] | undefined)?.[1]
  if (!second) return undefined
  const target = unwrap(second)
  if (target.type === 'Identifier' && target.name === 'undefined') return undefined
  if (target.type === 'Literal' && target.value === null) return undefined
  return target
}

/** 调用的名字：`save()`、`store.save()`、`store['save']()`、`this.#save()`、`(save as T)()` 都是 save */
function calledName(node: Node): string | undefined {
  if (node.type !== 'CallExpression') return undefined
  const callee = unwrap(node.callee as Node)
  if (callee.type === 'MemberExpression') return memberPropertyName(callee)
  // `holdReloadDuring(action)` 会执行 action 并把错误原样抛出，等同于 `action()`（routing/chunk-reload.ts）
  const [action] = node.arguments as Node[]
  if (callee.name === 'holdReloadDuring' && action?.type === 'Identifier')
    return String(action.name)
  return callee.type === 'Identifier' ? String(callee.name) : undefined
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

/**
 * 向上追踪 Promise 拒绝传递状态：
 * `void` 与 `Promise.allSettled` / `Promise.any` 会切断原拒绝向外传递，
 * 只有 `propagates && !voided && !awaited` 时，链上的 `.catch` / `.then(ok, err)` 或 `await` 才真正接到原拒绝。
 */
interface RejectionFlow {
  awaited: boolean
  voided: boolean
  propagates: boolean
}

function canDeliverRejection(flow: RejectionFlow): boolean {
  return flow.propagates && !flow.voided && !flow.awaited
}

/** 仅当原拒绝仍可传递时，检测当前节点是否为 `.catch(...)` 或带拒绝回调的 `.then(ok, err)` */
function rejectionCallbackOutcome(
  inner: Node,
  parent: Node,
  flow: RejectionFlow,
): 'yes' | 'swallowed' | undefined {
  if (!canDeliverRejection(flow)) return undefined
  if (
    inner.type !== 'MemberExpression' ||
    parent.type !== 'CallExpression' ||
    parent.callee !== inner
  )
    return undefined
  if (calledName(parent) === 'catch') return callsSessionEnd(parent) ? 'yes' : 'swallowed'
  const onRejected = thenRejectionHandler(parent)
  if (onRejected) return callsSessionEnd(onRejected) ? 'yes' : 'swallowed'
  return undefined
}

/** 根据当前祖先节点更新拒绝传递状态（`void`、`Promise.allSettled` / `Promise.any`、`await`） */
function advanceRejectionFlow(parent: Node, flow: RejectionFlow): void {
  if (parent.type === 'UnaryExpression' && parent.operator === 'void' && !flow.awaited) {
    flow.voided = true
    flow.propagates = false
  }
  // `Promise.allSettled([p])` / `Promise.any([p])` 吞掉单个元素拒绝，后续 `.catch`/`.then(_, err)` 与 `await` 均接不到原拒绝
  if (!flow.awaited && isPromiseMethod(parent, ['allSettled', 'any'])) flow.propagates = false
  if (parent.type === 'AwaitExpression' && canDeliverRejection(flow)) flow.awaited = true
}

/**
 * 同一 BlockStatement 中，`varName` 在声明之后是否被真正传播 rejection 的 `.catch()` / `.then(ok, err)` 接住，
 * 或经 `await` 交给同块内的就近 `try/catch` / 传给外层 `try`。
 */
function varHandledInBlock(
  block: Node,
  declStatement: Node,
  varName: string,
): 'awaited' | 'caught-yes' | 'caught-swallowed' | 'none' {
  const statements = (block.body as Node[] | undefined) ?? []
  const index = statements.indexOf(declStatement)
  if (index === -1) return 'none'
  let awaited = false
  let caught: 'caught-yes' | 'caught-swallowed' | undefined
  for (const statement of statements.slice(index + 1)) {
    walk(statement, (node, parents) => {
      // 不跨进嵌套函数，只看当前块同步执行的等待/捕获
      if (parents.some(isFunction)) return
      if (node.type === 'Identifier' && node.name === varName) {
        // 沿祖先链检查 rejection 是否被可接到原拒绝的 `.catch` / `.then(ok, err)` 处理，或经 `await` 按就近 try/catch 判定
        let inner: Node = node
        const flow: RejectionFlow = { awaited: false, voided: false, propagates: true }
        for (const anc of [...parents].reverse()) {
          if (isFunction(anc)) return
          const callbackOutcome = rejectionCallbackOutcome(inner, anc, flow)
          if (callbackOutcome) {
            if (callbackOutcome === 'swallowed') caught = 'caught-swallowed'
            else if (!caught) caught = 'caught-yes'
            return
          }
          advanceRejectionFlow(anc, flow)
          if (anc.type === 'TryStatement' && anc.block === inner && isNode(anc.handler)) {
            if (!flow.awaited) return
            if (!callsSessionEnd(anc.handler)) caught = 'caught-swallowed'
            else if (!caught) caught = 'caught-yes'
            return
          }
          inner = anc
        }
        if (flow.awaited) awaited = true
      }
    })
  }
  if (caught) return caught
  return awaited ? 'awaited' : 'none'
}

type Outcome = { handled: 'yes' | 'swallowed' | 'uncaught'; owner?: string; next?: string }

/**
 * 一次调用的错误归谁：包着它的 catch 或 `.catch()` / `.then(ok, err)` 是否交给 sessionEndMessage；都没有时，`owner` 是所在函数的名字。
 * 写成 `act(() => save())` 时由 act 调用那个参数，`next` 为参数名，改查它。
 * TryStatement 必须经过同作用域且真正传播 rejection 的 `await`（如 `await fn()`、`const p = fn(); await p`、`await Promise.all([fn()])`，
 * 不含 `Promise.allSettled` / `Promise.any` 与未 await 的 `void`）。
 */
function resolveCall(body: readonly Node[], node: Node, parents: readonly Node[]): Outcome {
  let inner = node
  let crossed = false
  const flow: RejectionFlow = { awaited: false, voided: false, propagates: true }
  let assignedVar: string | undefined
  for (const parent of [...parents].reverse()) {
    const callbackOutcome = rejectionCallbackOutcome(inner, parent, flow)
    if (callbackOutcome) return { handled: callbackOutcome }
    advanceRejectionFlow(parent, flow)
    if (
      parent.type === 'VariableDeclarator' &&
      parent.init === inner &&
      canDeliverRejection(flow) &&
      isNode(parent.id) &&
      parent.id.type === 'Identifier'
    )
      assignedVar = String(parent.id.name)
    if (parent.type === 'BlockStatement' && assignedVar && !flow.awaited && !flow.voided) {
      const check = varHandledInBlock(parent, inner, assignedVar)
      if (check === 'awaited') flow.awaited = true
      else if (check === 'caught-yes') return { handled: 'yes' }
      else if (check === 'caught-swallowed') return { handled: 'swallowed' }
      assignedVar = undefined
    }
    if (parent.type === 'TryStatement' && parent.block === inner && isNode(parent.handler)) {
      if (flow.voided) return { handled: 'uncaught', owner: 'void-in-try' }
      if (!flow.awaited) return { handled: 'uncaught', owner: 'unawaited-in-try' }
      return { handled: callsSessionEnd(parent.handler) ? 'yes' : 'swallowed' }
    }
    if (isFunction(inner) && parent.type === 'CallExpression') {
      const callee = parent.callee as Node
      const next =
        callee.type === 'Identifier'
          ? paramName(body, String(callee.name), (parent.arguments as Node[]).indexOf(inner))
          : undefined
      if (next) return { handled: 'uncaught', next }
    }
    // 表达式语句中未 await 就丢弃的 Promise，外层函数/try 均无法接住
    if (parent.type === 'ExpressionStatement' && !flow.awaited && flow.propagates)
      flow.voided = true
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

/** 从 ObjectPattern（解构赋值/参数）提取被 accept 接收的本地名 -> 导出名 */
function collectObjectPattern(
  pattern: Node,
  target: string,
  accept: (target: string, name: string) => boolean,
  locals: Map<string, string>,
) {
  if (pattern.type !== 'ObjectPattern') return
  for (const prop of (pattern.properties as Node[] | undefined) ?? []) {
    if (!('key' in prop && 'value' in prop)) continue
    const key = prop.key as Node | undefined
    if (key?.type !== 'Identifier') continue
    const exported = String(key.name)
    if (!accept(target, exported)) continue
    let val = prop.value as Node | undefined
    if (val?.type === 'AssignmentPattern') val = val.left as Node | undefined
    if (val?.type === 'Identifier') locals.set(String(val.name), exported)
  }
}

interface ImportedBindings {
  /** 本地标识符 -> 导出名（含具名静态导入、动态导入解构、命名空间解构） */
  readonly locals: Map<string, string>
  /** 命名空间标识符 -> 目标文件相对路径（含 `import * as ns`、`const ns = await import(...)`、`.then((ns) => ...)`） */
  readonly namespaces: Map<string, string>
  /** 本文件是否以任何形式（静态/命名空间/动态）引入了匹配 `target` 的模块 */
  readonly matchedTargets: Set<string>
}

/** 扫描静态具名导入、命名空间导入（`import * as ns`）与动态导入（`await import(...)` / `.then(...)`） */
function bindingsOf(
  file: string,
  body: readonly Node[],
  accept: (target: string, name: string) => boolean,
): ImportedBindings {
  const locals = new Map<string, string>()
  const namespaces = new Map<string, string>()
  const matchedTargets = new Set<string>()
  const dir = dirname(file)

  // 1. 静态导入：具名导入 + 命名空间导入
  for (const statement of body) {
    if (statement.type !== 'ImportDeclaration') continue
    const sourceNode = statement.source as Node | undefined
    const value = typeof sourceNode?.value === 'string' ? sourceNode.value : ''
    if (!value.startsWith('.')) continue
    const target = join(dir, value)
    for (const item of (statement.specifiers as Node[] | undefined) ?? []) {
      if (item.type === 'ImportSpecifier') {
        const imported = item.imported as Node | undefined
        const local = item.local as Node | undefined
        if (imported?.type === 'Identifier' && local?.type === 'Identifier') {
          const name = String(imported.name)
          if (accept(target, name)) {
            locals.set(String(local.name), name)
            matchedTargets.add(target)
          }
        }
      } else if (item.type === 'ImportNamespaceSpecifier') {
        const local = item.local as Node | undefined
        if (local?.type === 'Identifier') {
          namespaces.set(String(local.name), target)
          if (accept(target, '*')) matchedTargets.add(target)
        }
      }
    }
  }

  // 2. 动态导入：`await import('./x')` 与 `import('./x').then(...)`
  for (const statement of body) {
    walk(statement, (node, parents) => {
      if (node.type !== 'ImportExpression') return
      const sourceNode = node.source as Node | undefined
      const value = staticString(sourceNode) ?? ''
      if (!value.startsWith('.')) return
      const target = join(dir, value)
      if (accept(target, '*')) matchedTargets.add(target)
      const parent = parents.at(-1)
      const grandparent = parents.at(-2)
      // `const { fn, fn: alias } = await import('./x')` 或 `const mod = await import('./x')`
      if (parent?.type === 'AwaitExpression' && grandparent?.type === 'VariableDeclarator') {
        const id = grandparent.id as Node | undefined
        if (id?.type === 'ObjectPattern') {
          const before = locals.size
          collectObjectPattern(id, target, accept, locals)
          if (locals.size > before) matchedTargets.add(target)
        } else if (id?.type === 'Identifier') {
          namespaces.set(String(id.name), target)
        }
      }
      // `import('./x').then((mod) => ...)` 或 `import('./x').then(({ fn }) => ...)`
      if (
        parent?.type === 'MemberExpression' &&
        parent.object === node &&
        grandparent?.type === 'CallExpression' &&
        grandparent.callee === parent &&
        calledName(grandparent) === 'then'
      ) {
        const callback = (grandparent.arguments as Node[] | undefined)?.[0]
        if (callback && isFunction(callback)) {
          const firstParam = (callback.params as Node[] | undefined)?.[0]
          if (firstParam?.type === 'Identifier') namespaces.set(String(firstParam.name), target)
          else if (firstParam?.type === 'ObjectPattern') {
            const before = locals.size
            collectObjectPattern(firstParam, target, accept, locals)
            if (locals.size > before) matchedTargets.add(target)
          }
        }
      }
    })
  }

  // 3. 对命名空间变量的解构：`const { deleteReading: del } = readings`
  if (namespaces.size > 0) {
    for (const statement of body) {
      walk(statement, (node) => {
        if (node.type !== 'VariableDeclarator') return
        const init = isNode(node.init) ? unwrap(node.init) : undefined
        if (init?.type !== 'Identifier') return
        const target = namespaces.get(String(init.name))
        if (!target) return
        const id = node.id as Node | undefined
        if (id?.type === 'ObjectPattern') {
          const before = locals.size
          collectObjectPattern(id, target, accept, locals)
          if (locals.size > before) matchedTargets.add(target)
        }
      })
    }
  }

  return { locals, namespaces, matchedTargets }
}

/** 检测直接动态导入成员调用 `(await import('./x')).fn(...)` / `(await import('./x'))['fn'](...)` */
function directDynamicImportWrite(
  file: string,
  obj: Node,
  propName: string,
  accept: (target: string, name: string) => boolean,
): string | undefined {
  if (obj.type !== 'AwaitExpression') return undefined
  const arg = unwrap(obj.argument as Node)
  if (arg.type !== 'ImportExpression') return undefined
  const value = staticString(arg.source as Node | undefined) ?? ''
  if (!value.startsWith('.')) return undefined
  const target = join(dirname(file), value)
  return accept(target, propName) ? propName : undefined
}

const isCalled = (body: readonly Node[], name: string) => {
  let called = false
  for (const statement of body)
    walk(statement, (node) => {
      if (calledName(node) === name) called = true
    })
  return called
}

/** 追踪一个初始调用点及其本地转手包装函数（`submit` 调 `save`）的最终处理结果 */
function followCallOutcomes(body: readonly Node[], initial: Outcome): Outcome[] {
  const outcomes: Outcome[] = []
  const seen = new Set<string>()
  const pending: string[] = []
  const enqueue = (outcome: Outcome) => {
    const next = outcome.next ?? outcome.owner
    if (outcome.handled === 'uncaught' && next && isCalled(body, next)) pending.push(next)
    else outcomes.push(outcome)
  }
  enqueue(initial)
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    if (seen.has(current)) continue
    seen.add(current)
    for (const statement of body)
      walk(statement, (node, parents) => {
        if (calledName(node) !== current) return
        enqueue(resolveCall(body, node, parents))
      })
  }
  return outcomes
}

/** 本文件对写入 `name` 的调用（用于 FORWARDS 接收方按函数名扫描） */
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

interface ScannedCall extends Outcome {
  readonly file: string
  readonly name: string
  readonly forward?: string | undefined
  readonly key: string
  readonly via: string
}

/** 扫描单个源码文件中所有通过静态、命名空间或动态导入发起的匹配写入调用 */
function scanImportedWrites(
  file: string,
  source: string,
  accept: (target: string, name: string) => boolean,
): ScannedCall[] {
  const body = parse(file, source) as unknown as Node[]
  const { locals, namespaces } = bindingsOf(file, body, accept)
  const found: ScannedCall[] = []
  for (const statement of body) {
    walk(statement, (node, parents) => {
      if (node.type !== 'CallExpression') return
      const callee = unwrap(node.callee as Node)
      let exported: string | undefined
      if (callee.type === 'Identifier') {
        exported = locals.get(String(callee.name))
      } else if (callee.type === 'MemberExpression') {
        const propName = memberPropertyName(callee)
        if (propName) {
          const obj = unwrap(callee.object as Node)
          if (obj.type === 'Identifier') {
            const target = namespaces.get(String(obj.name))
            if (target && accept(target, propName)) exported = propName
          } else {
            exported = directDynamicImportWrite(file, obj, propName, accept)
          }
        }
      }
      if (!exported) return
      for (const outcome of followCallOutcomes(body, resolveCall(body, node, parents)))
        found.push({
          ...outcome,
          file,
          name: exported,
          key: `${file}#${exported}`,
          via: `${file}#${outcome.owner}`,
        })
    })
  }
  return found
}

/** `file` 是否通过静态/命名空间/动态导入引入了目标模块 `from` */
function importsModule(file: string, source: string, from: string): boolean {
  const body = parse(file, source) as unknown as Node[]
  return bindingsOf(file, body, (target) => target === from).matchedTargets.has(from)
}

/** 扫描全部直接导入的写入，加上经 FORWARDS 转手来的接收方调用 */
const directCalls = [...sources.entries()].flatMap(([file, source]) =>
  scanImportedWrites(file, source, (target, item) => writes.has(`${target}#${item}`)),
)
const forwardTargets: { file: string; name: string; forward: string }[] = []
for (const [forward, to] of Object.entries(FORWARDS)) {
  const [from = '', name = ''] = forward.split('#')
  if (to !== 'importers') forwardTargets.push({ ...to, forward })
  else
    for (const [file, source] of sources)
      if (importsModule(file, source, from)) forwardTargets.push({ file, name, forward })
}
const forwardCalls: ScannedCall[] = forwardTargets.flatMap(({ file, name, forward }) =>
  callsIn(file, sources.get(file) ?? '', name).map((outcome) => ({
    ...outcome,
    file,
    name,
    forward,
    key: `${file}#${name}`,
    via: `${file}#${outcome.owner}`,
  })),
)
const calls: ScannedCall[] = [...directCalls, ...forwardCalls]
const unhandled = calls.filter(
  (call) => call.handled !== 'yes' && !(call.handled === 'uncaught' && call.via in FORWARDS),
)

describe('写入按钮处理会话失效与封禁', () => {
  it('扫到直接调用的，也扫到转手的：铃铛、通知区、回复评分、开始对话、解锁报价校验', () => {
    expect([...writes]).toEqual(
      expect.arrayContaining([
        'features/deletion/deletion.functions.ts#removeAccount',
        'features/billing/signup.functions.ts#claimSignupBonus',
        'features/profiles/profiles.functions.ts#createBirthProfile',
        'features/billing/customer.functions.ts#checkoutCustomer',
        'features/readings/unlock-check.functions.ts#checkReadingOffer',
      ]),
    )
    expect(calls.filter((call) => call.handled === 'yes').map((call) => call.key)).toEqual(
      expect.arrayContaining([
        'features/deletion/deletion-section.tsx#removeAccount',
        'features/profiles/profiles-page.tsx#deleteBirthProfile',
        'routes/app/$slug/billing.tsx#checkoutCustomer',
        'features/readings/unlock-card.tsx#checkoutCustomer',
        'features/readings/unlock-card.tsx#checkReadingOffer',
        'features/readings/report-page.tsx#deleteReading',
        'features/ai/chat-page.tsx#createConversation',
        'features/ai/chat-page.tsx#setConversationArchived',
        'features/ai/conversation-list.tsx#createConversation',
        'features/ai/conversation-list.tsx#renameConversation',
        'features/ai/conversation-list.tsx#setConversationArchived',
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

  describe('扫描器自身防回归校验', () => {
    const acceptDemo = (target: string, name: string) =>
      target === 'features/demo/api.functions.ts' && (name === 'saveItem' || name === '*')

    it('抓出命名空间导入（含成员调用与解构）的未处理调用', () => {
      const code = `
        import * as api from './api.functions.ts'
        export async function submit() {
          await api.saveItem()
        }
        export async function submitDestructured() {
          const { saveItem: save } = api
          await save()
        }
      `
      const result = scanImportedWrites('features/demo/page.tsx', code, acceptDemo)
      expect(result).toHaveLength(2)
      expect(result.every((item) => item.handled === 'uncaught')).toBe(true)
    })

    it('抓出动态 import() 解构、命名空间与 .then() 回调里的未处理调用', () => {
      const code = `
        export async function a() {
          const { saveItem } = await import('./api.functions.ts')
          await saveItem()
        }
        export async function b() {
          const mod = await import('./api.functions.ts')
          await mod.saveItem()
        }
        export function c() {
          void import('./api.functions.ts').then((mod) => mod.saveItem())
        }
        export function d() {
          void import('./api.functions.ts').then(({ saveItem }) => saveItem())
        }
      `
      const result = scanImportedWrites('features/demo/page.tsx', code, acceptDemo)
      expect(result).toHaveLength(4)
      expect(result.every((item) => item.handled === 'uncaught')).toBe(true)
    })

    it('抓出 try 块中用 void 发起写入的伪捕获', () => {
      const code = `
        import { saveItem } from './api.functions.ts'
        export async function submit(locale: string) {
          try {
            void saveItem()
          } catch (error) {
            sessionEndMessage(error, locale)
          }
        }
      `
      const result = scanImportedWrites('features/demo/page.tsx', code, acceptDemo)
      expect(result).toHaveLength(1)
      expect(result[0]?.handled).toBe('uncaught')
      expect(result[0]?.owner).toBe('void-in-try')
    })

    it('抓出 try 块中漏写 await（含直接调用与 return）的伪捕获', () => {
      const code = `
        import { saveItem } from './api.functions.ts'
        export async function a(locale: string) {
          try {
            saveItem()
          } catch (error) {
            sessionEndMessage(error, locale)
          }
        }
        export async function b(locale: string) {
          try {
            return saveItem()
          } catch (error) {
            sessionEndMessage(error, locale)
          }
        }
      `
      const result = scanImportedWrites('features/demo/page.tsx', code, acceptDemo)
      expect(result).toHaveLength(2)
      expect(result.every((item) => item.handled === 'uncaught')).toBe(true)
    })

    it('合法的 void fn().catch(sessionEndMessage) 与 try { void (await fn()) } 以及局部变量 await 通过', () => {
      const code = `
        import { saveItem } from './api.functions.ts'
        export function a(locale: string) {
          void saveItem().catch((error) => sessionEndMessage(error, locale))
        }
        export async function b(locale: string) {
          try {
            void (await saveItem())
          } catch (error) {
            sessionEndMessage(error, locale)
          }
        }
        export async function c(locale: string) {
          try {
            const pending = saveItem()
            await pending
          } catch (error) {
            sessionEndMessage(error, locale)
          }
        }
      `
      const result = scanImportedWrites('features/demo/page.tsx', code, acceptDemo)
      expect(result).toHaveLength(3)
      expect(result.every((item) => item.handled === 'yes')).toBe(true)
    })

    it('抓出 try 中经 Promise.allSettled / Promise.any 或 .then(ok, err) 吞掉拒绝的伪捕获', () => {
      const code = `
        import * as api from './api.functions.ts'
        export async function a(locale: string) {
          try {
            await Promise.allSettled([api.saveItem()])
          } catch (error) {
            sessionEndMessage(error, locale)
          }
        }
        export async function b(locale: string) {
          try {
            const pending = api.saveItem()
            await Promise.allSettled([pending])
          } catch (error) {
            sessionEndMessage(error, locale)
          }
        }
        export async function c(locale: string) {
          try {
            await api.saveItem().then(() => {}, () => {})
          } catch (error) {
            sessionEndMessage(error, locale)
          }
        }
        export async function d(locale: string) {
          try {
            const pending = api.saveItem()
            await pending.then(() => {}, () => {})
          } catch (error) {
            sessionEndMessage(error, locale)
          }
        }
      `
      const result = scanImportedWrites('features/demo/page.tsx', code, acceptDemo)
      expect(result).toHaveLength(4)
      expect(result.every((item) => item.handled !== 'yes')).toBe(true)
    })

    it('合法的 Promise.all 与 .then(ok, sessionEndMessage) 及单参 .then(ok) 经 catch 通过', () => {
      const code = `
        import * as api from './api.functions.ts'
        export async function a(locale: string) {
          try {
            await Promise.all([api.saveItem()])
          } catch (error) {
            sessionEndMessage(error, locale)
          }
        }
        export async function b(locale: string) {
          await api.saveItem().then(() => {}, (error) => sessionEndMessage(error, locale))
        }
        export async function c(locale: string) {
          try {
            await api.saveItem().then((res) => res)
          } catch (error) {
            sessionEndMessage(error, locale)
          }
        }
      `
      const result = scanImportedWrites('features/demo/page.tsx', code, acceptDemo)
      expect(result).toHaveLength(3)
      expect(result.every((item) => item.handled === 'yes')).toBe(true)
    })

    it('抓出静态命名空间与动态 import() 的字符串字面量/无插值模板字面量下标成员调用', () => {
      const code = `
        import * as api from './api.functions.ts'
        export async function a() {
          await api['saveItem']()
        }
        export async function b() {
          await api[\`saveItem\`]()
        }
        export async function c() {
          await (await import('./api.functions.ts'))['saveItem']()
        }
        export async function d() {
          await (await import(\`./api.functions.ts\`))[\`saveItem\`]()
        }
      `
      const result = scanImportedWrites('features/demo/page.tsx', code, acceptDemo)
      expect(result).toHaveLength(4)
      expect(result.every((item) => item.handled === 'uncaught')).toBe(true)
    })

    it('抓出 Promise.allSettled / Promise.any 后接 .catch / .then 拒绝回调与内层空 catch 吞掉局部 Promise 的伪捕获', () => {
      const code = `
        import * as api from './api.functions.ts'
        export async function a(locale: string) {
          await Promise.allSettled([api.saveItem()]).catch((error) => sessionEndMessage(error, locale))
        }
        export async function b(locale: string) {
          const pending = api.saveItem()
          await Promise.any([pending]).catch((error) => sessionEndMessage(error, locale))
        }
        export async function c(locale: string) {
          try {
            const pending = api.saveItem()
            try {
              await pending
            } catch {}
          } catch (error) {
            sessionEndMessage(error, locale)
          }
        }
        export async function d(locale: string) {
          await Promise.allSettled([api.saveItem()]).then(
            () => {},
            (error) => sessionEndMessage(error, locale),
          )
        }
        export async function e(locale: string) {
          const pending = api.saveItem()
          await Promise.any([pending]).then(
            () => {},
            (error) => sessionEndMessage(error, locale),
          )
        }
      `
      const result = scanImportedWrites('features/demo/page.tsx', code, acceptDemo)
      expect(result.map((item) => item.handled)).toEqual([
        'uncaught',
        'uncaught',
        'swallowed',
        'uncaught',
        'uncaught',
      ])
    })

    it('合法的 Promise.all 后接 .catch 与局部 Promise 在内层 try/catch 调用 sessionEndMessage 通过', () => {
      const code = `
        import * as api from './api.functions.ts'
        export async function a(locale: string) {
          await Promise.all([api.saveItem()]).catch((error) => sessionEndMessage(error, locale))
        }
        export async function b(locale: string) {
          const pending = api.saveItem()
          await Promise.all([pending]).catch((error) => sessionEndMessage(error, locale))
        }
        export async function c(locale: string) {
          const pending = api.saveItem()
          try {
            await pending
          } catch (error) {
            sessionEndMessage(error, locale)
          }
        }
      `
      const result = scanImportedWrites('features/demo/page.tsx', code, acceptDemo)
      expect(result).toHaveLength(3)
      expect(result.every((item) => item.handled === 'yes')).toBe(true)
    })
  })
})
