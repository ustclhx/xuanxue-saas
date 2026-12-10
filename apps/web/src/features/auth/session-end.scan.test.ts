import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { parseSync } from 'oxc-parser'
import { describe, expect, it } from 'vitest'

// 会话失效或封禁时，会话中间件以「转登录页的跳转」拒绝 server function。按钮里直接调用、又用 catch 显示
// 「失败，请重试」的写入会把跳转吃掉，页面既不跳登录也不说原因。静态扫描：引入了「经会话中间件的 POST
// server function」的文件必须把错误交给 sessionEndMessage（features/auth/session-end.ts）。
// 后台（features/admin）有自己的登录与提示，插件不在范围内。

const SRC = join(import.meta.dirname, '../..')
const SESSION_MIDDLEWARE = /\bwith(?:Session|RealSession|Workspace|Entitlement)\b/

/** 不经 sessionEndMessage 的文件与原因；只许减少 */
const EXEMPT: Record<string, string> = {
  'features/notifications/store.tsx': '只转发，错误由 notifications/center.tsx 处理',
  'features/ai/subject-chat.tsx': '作为 start 传给 ChatSession，错误由 ai/chat-session.ts 处理',
  'features/readings/report-chat.tsx': '同上',
  'features/readings/unlock-card.tsx': '欠账：解锁详批的旧标签页处理另行修改',
  'features/readings/report-page.tsx': '欠账：删除报告没有失败提示的位置',
  'features/ai/chat-page.tsx': '欠账：新建、归档对话没有接住抛出的错误',
  'features/ai/conversation-list.tsx': '欠账：对话列表的操作没有接住抛出的错误',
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

/** 引入了这些写入的文件 */
const callers = [...sources].flatMap(([file, source]) =>
  source.includes('functions.ts') &&
  parse(file, source).some(
    (statement) =>
      statement.type === 'ImportDeclaration' &&
      statement.importKind !== 'type' &&
      statement.source.value.startsWith('.') &&
      statement.specifiers.some(
        (item) =>
          item.type === 'ImportSpecifier' &&
          item.imported.type === 'Identifier' &&
          writes.has(`${join(dirname(file), statement.source.value)}#${item.imported.name}`),
      ),
  )
    ? [file]
    : [],
)

describe('写入按钮处理会话失效与封禁', () => {
  it('扫到删号、领取积分、出生档案与结账', () => {
    expect([...writes]).toEqual(
      expect.arrayContaining([
        'features/deletion/deletion.functions.ts#removeAccount',
        'features/billing/signup.functions.ts#claimSignupBonus',
        'features/profiles/profiles.functions.ts#createBirthProfile',
        'features/billing/customer.functions.ts#checkoutCustomer',
      ]),
    )
    expect(callers).toEqual(
      expect.arrayContaining([
        'features/deletion/deletion-section.tsx',
        'routes/app/$slug/billing.tsx',
      ]),
    )
  })

  it('调用处都把错误交给 sessionEndMessage', () => {
    const missing = callers.filter(
      (file) => !(file in EXEMPT) && !sources.get(file)?.includes('sessionEndMessage('),
    )
    expect(
      missing,
      'catch 里先调用 sessionEndMessage(error, pageLocale)：会话失效时转登录页并在登录后回到本页，封禁时返回封禁提示；' +
        '返回 null 才显示自己的失败提示（features/auth/session-end.ts）',
    ).toEqual([])
  })

  it('豁免的文件仍在、仍需要豁免', () => {
    const stale = Object.keys(EXEMPT).filter(
      (file) => !callers.includes(file) || sources.get(file)?.includes('sessionEndMessage('),
    )
    expect(stale, '从 EXEMPT 里删掉').toEqual([])
  })
})
