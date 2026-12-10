// biome-ignore-all lint/suspicious/noTemplateCurlyInString: 测试输入是含 SQL 插值的源码。
import assert from 'node:assert/strict'
import test from 'node:test'
import { checkSqlSite, missingSite, siteTables } from './check-sql-site.mjs'

const tables = new Set(['user', 'organization'])

test('读出 schema 里 site 非空且无默认值的表', () => {
  const schema = `export const user = pgTable(
  'user',
  { id: uuid('id'), site: siteColumn() },
)
export const session = pgTable(
  'session',
  { id: uuid('id') },
)
export const work = pgTable(
  'work',
  {
    site: text('site', { enum: ['east', 'west'] })
      .$type<Site>()
      .notNull(),
    title: text('title'),
  },
)
export const optional = pgTable(
  'optional',
  {
    site: text('site'),
    title: text('title').notNull(),
  },
)
export const defaulted = pgTable(
  'defaulted',
  { site: text('site').notNull().default('west') },
)`
  assert.deepEqual([...siteTables([schema])], ['user', 'work'])
})

test('插入带站点列的表却没写 site 时报出行号', () => {
  const source =
    'a\nawait sql`insert into "user" (id,name,email) values (${id},\'x\',${e})`\nawait sql`insert into organization(id,name,slug) values(1,2,3)`'
  assert.deepEqual(missingSite(source, tables), [
    { line: 2, table: 'user' },
    { line: 3, table: 'organization' },
  ])
})

test('带模式名的插入同样要写 site', () => {
  for (const source of [
    'insert into public.organization (id,name,slug) values (1,2,3)',
    'insert into "public"."organization" (id) values (1)',
  ])
    assert.deepEqual(missingSite(source, tables), [{ line: 1, table: 'organization' }])
})

test('写了 site、或插入的是没有站点列的表时不报', () => {
  for (const source of [
    'insert into "user" (id,name,email,site) values (1,2,3,4)',
    'INSERT INTO "organization" ("id", "site") VALUES (1, 2)',
    'INSERT INTO organization (ID, SITE) VALUES (1, 2)',
    '// 例：insert into organization (id) values (1)',
    ' * insert into organization (id) values (1)',
    'foo() // insert into organization (id) values (1)',
    'insert into member (id,organization_id) values (1,2)',
  ])
    assert.deepEqual(missingSite(source, tables), [])
})

test('本仓库当前没有漏写 site 的插入', () => {
  assert.deepEqual(checkSqlSite(process.cwd()), [])
})
