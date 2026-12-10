#!/usr/bin/env node
// 手写 SQL 插入带站点列的表时必须写 site（openspec split-site-accounts）：
// 数据库里 site 非空且无默认值，漏写只会在运行时（夜间端到端、集成测试）报 not-null，合并前的检查看不到。
// Drizzle 的 insert(...).values() 由类型检查守着（site 必填）；这里只查源码里的 `insert into <表>(<列>)` 文字。
// 哪些表必须写 site 从 packages/db/src/schema 读取（siteColumn()，或非空且无默认值的 site 列），不在这里手抄。
// 迁移文件（packages/db/migrations）是历史记录，不查。
// 由 pnpm check 运行（scripts/check-sql-site.test.mjs 同时核对规则本身）。
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain } from './lib/is-main.mjs'

const SCHEMA_DIR = 'packages/db/src/schema'

/** schema 源码里 site 列非空且无数据库默认值的表名：siteColumn()，或直接写的 `text('site')….notNull()` */
export function siteTables(schemaSources) {
  const tables = new Set()
  for (const source of schemaSources)
    for (const match of source.matchAll(/pgTable\(\s*'([^']+)'([\s\S]*?)\n\)/g))
      if (requiresSite(match[2] ?? '')) tables.add(match[1])
  return tables
}

function requiresSite(columns) {
  if (/\bsiteColumn\(\)/.test(columns)) return true
  // 列定义到本行末的逗号为止，链式调用折行时续行以 `.` 开头
  const own = /\btext\('site'[^\n]*(?:\n\s*\.[^\n]*)*/.exec(columns)?.[0] ?? ''
  return /\.notNull\(\)/.test(own) && !/\.default(?:Now|Random)?\(/.test(own)
}

/** 匹配处在注释里（整行 `//`、`*`、`--`，或行内先出现 `// `）：示例文字，不是要执行的 SQL */
function inComment(source, index) {
  const before = source.slice(source.lastIndexOf('\n', index - 1) + 1, index)
  return /^\s*(?:\/\/|\/?\*|--)/.test(before) || /(?:^|\s)\/\/\s/.test(before)
}

/** PostgreSQL 标识符：带引号的原样，未加引号的按小写 */
const identifier = (text) => {
  const name = text.trim()
  return name.startsWith('"') ? name.replace(/"/g, '') : name.toLowerCase()
}

/** 源码里插入这些表却没写 site 列的语句：返回行号与表名 */
export function missingSite(source, tables) {
  const hits = []
  // 表名可带模式名（public.organization、"public"."user"）
  const pattern = /insert\s+into\s+(?:"?\w+"?\s*\.\s*)?("\w+"|\w+)\s*(?:as\s+\w+\s*)?\(([^)]*)\)/gi
  for (const match of source.matchAll(pattern)) {
    const table = identifier(match[1] ?? '')
    if (!tables.has(table) || inComment(source, match.index)) continue
    const columns = (match[2] ?? '').split(',').map(identifier)
    if (columns.includes('site')) continue
    hits.push({ line: source.slice(0, match.index).split('\n').length, table })
  }
  return hits
}

export function checkSqlSite(root) {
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
  const tables = siteTables(
    files
      .filter((file) => file.startsWith(`${SCHEMA_DIR}/`))
      .map((file) => readFileSync(join(root, file), 'utf8')),
  )
  if (tables.size === 0)
    throw new Error(`${SCHEMA_DIR} 里没有找到必须写 site 的表，检查规则需要更新`)
  return files.flatMap((file) =>
    missingSite(readFileSync(join(root, file), 'utf8'), tables).map((hit) => ({ file, ...hit })),
  )
}

if (isMain(import.meta.url)) {
  const hits = checkSqlSite(process.cwd())
  for (const { file, line, table } of hits)
    console.error(
      `${file}:${line}：insert into ${table} 没有写 site 列。该表的 site 非空且没有默认值，运行时会报 not-null；` +
        `在列清单里加上 site 并给 'east' 或 'west'（端到端本地按西方站，一般写 'west'）。`,
    )
  if (hits.length) process.exit(1)
  console.log('手写 SQL 插入带站点列的表都写了 site')
}
