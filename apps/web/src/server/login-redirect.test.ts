import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { parse } from '@babel/parser'
import { describe, expect, it } from 'vitest'
import { PAGE_LOCALE_HEADER } from '../features/i18n/auth-locale.ts'

// 守卫：服务端转登录页只能经 server/login-redirect.server.ts 的 loginRedirect（保留语言与站点、整页加载）。
// 直接 redirect 到 '/login' 在客户端跳转时会按应用区的「英文」重新加前缀，韩语、中文等页面的访客
// 落到英文登录页（2026-12-03 线上问题）。客户端整页跳转（window.location、<a href>）要用 localizeHref('/login', …)。
// 按语法树检查：跳转调用的参数里（含本文件或其他文件的常量、展开的函数返回值、条件分支）出现未本地化的
// '/login…' 地址就报错；localizeHref(…) 里的地址已本地化，不算。
const SRC = join(import.meta.dirname, '..')
const PLUGINS = join(SRC, '../../../plugins')
const ALLOWED = new Set(['src/server/login-redirect.server.ts'])

type Node = { type: string; [key: string]: unknown }

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory())
      return ['paraglide', 'node_modules', 'dist'].includes(name) ? [] : files(path)
    return /\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) ? [path] : []
  })
}

function parseSource(source: string): Node {
  return parse(source, {
    sourceType: 'module',
    plugins: ['typescript', 'jsx'],
    errorRecovery: true,
  }) as unknown as Node
}

function children(node: Node): Node[] {
  const result: Node[] = []
  for (const [key, value] of Object.entries(node)) {
    if (
      ['loc', 'start', 'end', 'extra', 'comments', 'leadingComments', 'trailingComments'].includes(
        key,
      )
    )
      continue
    for (const item of Array.isArray(value) ? value : [value])
      if (item && typeof item === 'object' && typeof (item as Node).type === 'string')
        result.push(item as Node)
  }
  return result
}

function walk(node: Node, visit: (node: Node, parents: Node[]) => void, parents: Node[] = []) {
  visit(node, parents)
  for (const child of children(node)) walk(child, visit, [...parents, node])
}

/** 本文件的变量与函数定义：名字 → 初始值 / 函数体 */
function collectDefinitions(ast: Node, into: Map<string, Node[]>, exportedOnly = false) {
  const add = (name: unknown, node: unknown) => {
    if (typeof name !== 'string' || !node) return
    into.set(name, [...(into.get(name) ?? []), node as Node])
  }
  walk(ast, (node, parents) => {
    if (
      exportedOnly &&
      parents.at(-2)?.type !== 'ExportNamedDeclaration' &&
      parents.at(-1)?.type !== 'ExportNamedDeclaration'
    )
      return
    if (node.type === 'VariableDeclarator' && (node.id as Node).type === 'Identifier')
      add((node.id as Node).name, node.init)
    if (node.type === 'FunctionDeclaration' && node.id) add((node.id as Node).name, node.body)
  })
}

/** 全部文件的导出：`<绝对路径>#<导出名>` → 定义（按导入模块与原导出名追溯，导入时改名也能找到） */
type Exports = Map<string, Node[]>

function collectExports(path: string, ast: Node, into: Exports) {
  const own = new Map<string, Node[]>()
  collectDefinitions(ast, own, true)
  for (const [name, defs] of own) into.set(`${path}#${name}`, defs)
}

/** 导入说明符对应的文件（相对路径与 `@web/` 别名；不带扩展名时补 .ts / .tsx） */
function resolveModule(from: string, specifier: string): string | undefined {
  const base = specifier.startsWith('.')
    ? resolve(dirname(from), specifier)
    : specifier.startsWith('@web/')
      ? join(SRC, specifier.slice('@web/'.length))
      : undefined
  if (!base) return undefined
  return /\.(ts|tsx)$/.test(base) ? base : `${base}.ts`
}

/**
 * 本文件的导入：本地名 → 其他文件的导出定义；以及 `@tanstack/react-router` 的 redirect 的本地名（含改名导入）
 */
function imports(file: string, ast: Node, exports: Exports) {
  const defs = new Map<string, Node[]>()
  const redirects = new Set(['redirect'])
  walk(ast, (node) => {
    if (node.type !== 'ImportDeclaration') return
    const specifier = (node.source as Node).value as string
    const module = resolveModule(file, specifier)
    for (const item of node.specifiers as Node[]) {
      if (item.type !== 'ImportSpecifier') continue
      const local = (item.local as Node).name as string
      const imported = ((item.imported as Node).name ?? (item.imported as Node).value) as string
      if (specifier === '@tanstack/react-router' && imported === 'redirect') redirects.add(local)
      const found = module && exports.get(`${module}#${imported}`)
      if (found) defs.set(local, found)
    }
  })
  return { defs, redirects }
}

const isLoginText = (text: unknown) => typeof text === 'string' && /^\/login(?:[?#/]|$)/.test(text)

function calleeName(node: Node): string | undefined {
  const callee = node.callee as Node
  if (callee.type === 'Identifier') return callee.name as string
  if (callee.type === 'MemberExpression' && (callee.property as Node).type === 'Identifier')
    return (callee.property as Node).name as string
  return undefined
}

/** 子树里有没有未本地化的登录页地址（沿常量与本地函数追溯，深度有限） */
function mentionsLogin(node: Node, defs: Map<string, Node[]>, depth = 0): boolean {
  if (depth > 4) return false
  if (node.type === 'StringLiteral') return isLoginText(node.value)
  if (node.type === 'TemplateLiteral') {
    const head = ((node.quasis as Node[])[0]?.value as { cooked?: string })?.cooked
    // `${LOGIN_PATH}?…`：开头是表达式时看它
    const first = (node.expressions as Node[])[0]
    return head === '' && first ? mentionsLogin(first, defs, depth) : isLoginText(head)
  }
  if (node.type === 'BinaryExpression' && node.operator === '+')
    return mentionsLogin(node.left as Node, defs, depth)
  if (node.type === 'CallExpression' && calleeName(node) === 'localizeHref') return false
  if (node.type === 'Identifier')
    return (defs.get(node.name as string) ?? []).some((def) => mentionsLogin(def, defs, depth + 1))
  // 属性名与对象键不是变量引用
  if (node.type === 'MemberExpression' && !node.computed)
    return mentionsLogin(node.object as Node, defs, depth)
  if (node.type === 'ObjectProperty' && !node.computed)
    return mentionsLogin(node.value as Node, defs, depth)
  if (node.type === 'CallExpression' && (node.callee as Node).type === 'Identifier') {
    const name = (node.callee as Node).name as string
    if (
      name !== 'encodeURIComponent' &&
      defs.has(name) &&
      mentionsLogin(node.callee as Node, defs, depth)
    )
      return true
  }
  return children(node).some((child) => mentionsLogin(child, defs, depth))
}

const LOCATION_CALLS = new Set(['assign', 'replace', 'open'])

function isLocation(node: Node): boolean {
  if (node.type === 'Identifier') return node.name === 'location'
  return (
    node.type === 'MemberExpression' &&
    (node.property as Node).type === 'Identifier' &&
    (node.property as Node).name === 'location'
  )
}

/** 一个文件里未本地化转登录页的位置（行号 + 说明） */
function loginRedirectProblems(
  source: string,
  file = join(SRC, 'fixture.ts'),
  exports: Exports = new Map(),
): string[] {
  const ast = parseSource(source)
  const { defs, redirects } = imports(file, ast, exports)
  collectDefinitions(ast, defs)
  const problems: string[] = []
  const report = (node: Node, message: string) =>
    problems.push(`${(node.loc as { start: { line: number } }).start.line} 行：${message}`)
  walk(ast, (node) => {
    if (node.type === 'CallExpression') {
      const name = calleeName(node)
      const args = node.arguments as Node[]
      // 客户端 navigate / <Link> 按当前页面语言加前缀，不在此列；redirect 可能在访客已进入应用区后执行
      if (name && redirects.has(name) && args.some((arg) => mentionsLogin(arg, defs)))
        report(
          node,
          `redirect 到 /login：服务端用 server/login-redirect.server.ts 的 loginRedirect(回跳地址)，客户端整页跳转用 localizeHref('/login', { locale: getLocale() })`,
        )
      const callee = node.callee as Node
      if (
        callee.type === 'MemberExpression' &&
        isLocation(callee.object as Node) &&
        LOCATION_CALLS.has(name ?? '') &&
        args.some((arg) => mentionsLogin(arg, defs))
      )
        report(
          node,
          `location.${name} 到 /login：用 localizeHref('/login', { locale: getLocale() })`,
        )
    }
    if (node.type === 'AssignmentExpression') {
      const left = node.left as Node
      const target =
        isLocation(left) ||
        (left.type === 'MemberExpression' &&
          isLocation(left.object as Node) &&
          (left.property as Node).name === 'href')
      if (target && mentionsLogin(node.right as Node, defs))
        report(node, `给 location 赋值 /login：用 localizeHref('/login', { locale: getLocale() })`)
    }
    if (
      node.type === 'JSXAttribute' &&
      (node.name as Node).name === 'href' &&
      node.value &&
      mentionsLogin(node.value as Node, defs)
    )
      report(node, `<a href> 指向 /login：用 localizeHref('/login', { locale: getLocale() })`)
  })
  return problems
}

describe('转登录页的写法', () => {
  it('仓库里没有未本地化的登录页跳转', () => {
    const all = [...files(SRC), ...files(PLUGINS)]
    const sources = new Map(all.map((path) => [path, readFileSync(path, 'utf8')]))
    // 只有写着 '/login' 的文件、或导入了这些文件所导出名字的文件才可能违规：先按文本筛，再解析语法树
    // （全部解析在 CI 上要 5 秒以上）
    const declaring = [...sources].filter(([, source]) => source.includes('/login'))
    const exports: Exports = new Map()
    for (const [path, source] of declaring) collectExports(path, parseSource(source), exports)
    // 导入语句里写的是原导出名（改名导入也是 `原名 as 别名`），按原名筛候选文件
    const names = [...new Set([...exports.keys()].map((key) => key.split('#')[1] ?? ''))]
    const candidates = [...sources].filter(
      ([, source]) => source.includes('/login') || names.some((name) => source.includes(name)),
    )
    const problems: string[] = []
    for (const [path, source] of candidates) {
      const file = relative(join(SRC, '..'), path)
      if (ALLOWED.has(file)) continue
      for (const problem of loginRedirectProblems(source, path, exports))
        problems.push(`${file} ${problem}`)
    }
    expect(problems).toEqual([])
  })

  // 审查中出现过的漏判写法，以及旧版各文件的写法
  it.each([
    [`throw redirect({ to: '/login', search: { redirect: x } })`],
    [`const LOGIN_PATH = '/login'\nthrow redirect({ href: LOGIN_PATH })`],
    [
      `export const ACCOUNT_LOGIN_HREF = \`/login?redirect=\${encodeURIComponent('/account')}\`\nthrow redirect({ href: ACCOUNT_LOGIN_HREF })`,
    ],
    [
      `const options = () => ({ to: '/login' })\nthrow redirect({ ...options(), reloadDocument: true })`,
    ],
    [`function options() { return { href: '/login?redirect=%2Fapp' } }\nthrow redirect(options())`],
    [`window.location.assign(signedOut ? '/login' : '/')`],
    [`location.replace('/login')`],
    [`window.location.href = \`/login?redirect=\${path}\``],
    [`const href = () => \`/login?redirect=\${path}\`\nconst el = <a href={href()}>x</a>`],
  ])('能拦住：%s', (source) => {
    expect(loginRedirectProblems(source)).not.toEqual([])
  })

  it('按导入模块和原导出名追溯：改名导入的常量和 redirect 也能拦住', () => {
    const constants = join(SRC, 'server/paths.ts')
    const exports: Exports = new Map()
    collectExports(constants, parseSource(`export const LOGIN_PATH = '/login'`), exports)
    const file = join(SRC, 'server/user.ts')
    expect(
      loginRedirectProblems(
        `import { LOGIN_PATH as signIn } from './paths.ts'\nthrow redirect({ href: signIn })`,
        file,
        exports,
      ),
    ).not.toEqual([])
    expect(
      loginRedirectProblems(
        `import { redirect as go } from '@tanstack/react-router'\nthrow go({ to: '/login' })`,
        file,
        exports,
      ),
    ).not.toEqual([])
    // 同名但来自别的模块的常量不追溯到这里
    expect(
      loginRedirectProblems(
        `import { LOGIN_PATH } from './other.ts'\nthrow redirect({ href: LOGIN_PATH })`,
        file,
        exports,
      ),
    ).toEqual([])
  })

  it.each([
    [`throw loginRedirect('/account')`],
    [`window.location.assign(localizeHref('/login?redirect=%2Faccount', { locale: getLocale() }))`],
    [`const el = <a href={localizeHref('/login', { locale: getLocale() })}>x</a>`],
    [`throw redirect({ to: '/app/$slug', params: { slug } })`],
    [`throw redirect({ href: '/logins-archive' })`],
  ])('不误报：%s', (source) => {
    expect(loginRedirectProblems(source)).toEqual([])
  })
})

it('服务端函数请求的 fetch 把页面语言写进同名请求头（start.ts 的 serverFns.fetch，写字面量以免多带模块进首页脚本）', () => {
  const ast = parseSource(readFileSync(join(SRC, 'start.ts'), 'utf8'))
  let found = false
  walk(ast, (node, parents) => {
    if (node.type !== 'CallExpression' || calleeName(node) !== 'set') return
    const [name] = node.arguments as Node[]
    if (name?.type !== 'StringLiteral' || name.value !== PAGE_LOCALE_HEADER) return
    // 在 serverFns: { fetch: … } 里
    const property = (key: string) =>
      parents.some(
        (parent) => parent.type === 'ObjectProperty' && (parent.key as Node).name === key,
      )
    found ||= property('serverFns') && property('fetch')
  })
  expect(found).toBe(true)
})

it('服务端函数请求单独要求完整的同源来源：分享页把整页来源收紧到域名后，仍能按来源页判断语言', () => {
  expect(readFileSync(join(SRC, 'start.ts'), 'utf8')).toMatch(
    /fetch\(input, \{ \.\.\.init, referrerPolicy: 'strict-origin-when-cross-origin' \}\)/,
  )
})
