#!/usr/bin/env node
// 手写 SQL 插入带站点列的表时必须写 site（openspec split-site-accounts）：
// 数据库里 site 非空且无默认值，漏写只会在运行时（夜间端到端、集成测试）报 not-null，合并前的检查看不到。
// Drizzle 的 insert(...).values() 由类型检查守着（site 必填）；这里只查源码里的 `insert into <表>(<列>)` 文字。
// 哪些表有站点列从 packages/db/src/schema 读取（用 siteColumn() 的表），不在这里手抄。
// 迁移文件（packages/db/migrations）是历史记录，不查。
// 由 pnpm check 运行（scripts/check-sql-site.test.mjs 同时核对规则本身）。
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain } from './lib/is-main.mjs'

const SCHEMA_DIR = 'packages/db/src/schema'

/** schema 源码里用 siteColumn() 的表名 */
export function siteTables(schemaSources) {
  const tables = new Set()
  for (const source of schemaSources)
    for (const match of source.matchAll(/pgTable\(\s*'([^']+)'([\s\S]*?)\n\)/g))
      if (/\bsiteColumn\(\)/.test(match[2] ?? '')) tables.add(match[1])
  return tables
}

/** 源码里插入这些表却没写 site 列的语句：返回行号与表名 */
export function missingSite(source, tables) {
  const hits = []
  const pattern = /insert\s+into\s+("?)([a-z_]+)\1\s*\(([^)]*)\)/gi
  for (const match of source.matchAll(pattern)) {
    const table = (match[2] ?? '').toLowerCase()
    if (!tables.has(table)) continue
    const columns = (match[3] ?? '').split(',').map((column) => column.trim().replace(/"/g, ''))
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
    throw new Error(`${SCHEMA_DIR} 里没有找到用 siteColumn() 的表，检查规则需要更新`)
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
