// biome-ignore-all lint/suspicious/noTemplateCurlyInString: 测试输入是含 SQL 插值的源码。
import assert from 'node:assert/strict'
import test from 'node:test'
import { checkSqlSite, missingSite, siteTables } from './check-sql-site.mjs'

const tables = new Set(['user', 'organization'])

test('读出 schema 里用 siteColumn() 的表', () => {
  const schema = `export const user = pgTable(
  'user',
  { id: uuid('id'), site: siteColumn() },
)
export const session = pgTable(
  'session',
  { id: uuid('id') },
)`
  assert.deepEqual([...siteTables([schema])], ['user'])
})

test('插入带站点列的表却没写 site 时报出行号', () => {
  const source =
    'a\nawait sql`insert into "user" (id,name,email) values (${id},\'x\',${e})`\nawait sql`insert into organization(id,name,slug) values(1,2,3)`'
  assert.deepEqual(missingSite(source, tables), [
    { line: 2, table: 'user' },
    { line: 3, table: 'organization' },
  ])
})

test('写了 site、或插入的是没有站点列的表时不报', () => {
  for (const source of [
    'insert into "user" (id,name,email,site) values (1,2,3,4)',
    'INSERT INTO "organization" ("id", "site") VALUES (1, 2)',
    'insert into member (id,organization_id) values (1,2)',
  ])
    assert.deepEqual(missingSite(source, tables), [])
})

test('本仓库当前没有漏写 site 的插入', () => {
  assert.deepEqual(checkSqlSite(process.cwd()), [])
})
