#!/usr/bin/env node
// 手写 SQL 插入带站点列的表时必须写 site（openspec split-site-accounts）：
// 数据库里 site 非空且无默认值，漏写只会在运行时（夜间端到端、集成测试）报 not-null，合并前的检查看不到。
// Drizzle 的 insert(...).values() 由类型检查守着（site 必填）；这里只查源码里的 `insert into <表>(<列>)` 文字。
// 哪些表必须写 site 由实际加载 packages/db/src/schema 的表定义得出（site 列非空且无默认值），不在这里手抄。
// 迁移文件（packages/db/migrations）是历史记录，不查。
// 由 pnpm check 运行（scripts/check-sql-site.test.mjs 同时核对规则本身）。
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isMain } from './lib/is-main.mjs'

// drizzle-orm 是 packages/db 的依赖，根目录解析不到；与 schema 用同一份，表的类型判断才成立
const fromDb = createRequire(new URL('../packages/db/package.json', import.meta.url))
const load = (id) => import(pathToFileURL(fromDb.resolve(id)).href)
const { is } = await load('drizzle-orm')
const { getTableConfig, PgTable } = await load('drizzle-orm/pg-core')

const SCHEMA = 'packages/db/src/schema/index.ts'

/** 真实的 Drizzle 表定义里 site 列非空且无数据库默认值的表名；传入 schema 模块的导出值 */
export function siteTables(exported) {
  const tables = new Set()
  for (const value of exported) {
    if (!is(value, PgTable)) continue
    const { name, columns } = getTableConfig(value)
    if (columns.some((column) => column.name === 'site' && column.notNull && !column.hasDefault))
      tables.add(name)
  }
  return tables
}

/** 把注释换成等长空白（保留换行，行号不变）；字符串与模板字面量里的 `//`、`/*` 不算注释 */
export function blankComments(source) {
  return source.replace(
    /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (token) => (token.startsWith('/') ? token.replace(/[^\n]/g, ' ') : token),
  )
}

/** PostgreSQL 标识符：带引号的原样，未加引号的按小写 */
const identifier = (text) => {
  const name = text.trim()
  return name.startsWith('"') ? name.replace(/"/g, '') : name.toLowerCase()
}

/** 源码里插入这些表却没写 site 列的语句：返回行号与表名 */
export function missingSite(source, tables) {
  const hits = []
  const code = blankComments(source)
  // 表名可带模式名（public.organization、"public"."user"）
  const pattern = /insert\s+into\s+(?:"?\w+"?\s*\.\s*)?("\w+"|\w+)\s*(?:as\s+\w+\s*)?\(([^)]*)\)/gi
  for (const match of code.matchAll(pattern)) {
    const table = identifier(match[1] ?? '')
    if (!tables.has(table)) continue
    const columns = (match[2] ?? '').split(',').map(identifier)
    if (columns.includes('site')) continue
    hits.push({ line: source.slice(0, match.index).split('\n').length, table })
  }
  return hits
}

export async function checkSqlSite(root) {
  const files = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    {
      cwd: root,
      encoding: 'utf8',
    },
  )
    .split('\0')
    .filter(
      (file) =>
        /\.[cm]?[jt]sx?$/.test(file) &&
        !file.startsWith('packages/db/migrations/') &&
        // 本检查自己的测试里是故意漏写 site 的样例
        file !== 'scripts/check-sql-site.test.mjs',
    )
  const schema = await import(pathToFileURL(join(root, SCHEMA)).href)
  const tables = siteTables(Object.values(schema))
  if (tables.size === 0) throw new Error(`${SCHEMA} 里没有找到必须写 site 的表，检查规则需要更新`)
  return files.flatMap((file) =>
    missingSite(readFileSync(join(root, file), 'utf8'), tables).map((hit) => ({ file, ...hit })),
  )
}

if (isMain(import.meta.url)) {
  const hits = await checkSqlSite(process.cwd())
  for (const { file, line, table } of hits)
    console.error(
      `${file}:${line}：insert into ${table} 没有写 site 列。该表的 site 非空且没有默认值，运行时会报 not-null；` +
        `在列清单里加上 site 并给 'east' 或 'west'（端到端本地按西方站，一般写 'west'）。`,
    )
  if (hits.length) process.exit(1)
  console.log('手写 SQL 插入带站点列的表都写了 site')
}
