// biome-ignore-all lint/suspicious/noTemplateCurlyInString: 测试输入是含 SQL 插值的源码。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { checkSqlSite, missingSite, siteTables } from './check-sql-site.mjs'

const fromDb = createRequire(new URL('../packages/db/package.json', import.meta.url))
const { pgTable, text, varchar } = await import(
  pathToFileURL(fromDb.resolve('drizzle-orm/pg-core')).href
)

const tables = new Set(['user', 'organization'])

test('按真实表定义取 site 非空且无默认值的表', () => {
  const site = () => text('site')
  const exported = [
    pgTable('filled', { site: site().notNull() }),
    pgTable('short', { site: varchar('site', { length: 8 }).notNull() }),
    // 同表其他列的约束不算到 site 上
    pgTable('optional', { site: site(), title: text('title').notNull() }),
    pgTable('neighbour', { site: site().notNull(), title: text('title').default('x') }),
    pgTable('defaulted', { site: site().notNull().default('west') }),
    pgTable('without', { title: text('title').notNull() }),
    'not a table',
  ]
  assert.deepEqual([...siteTables(exported)], ['filled', 'short', 'neighbour'])
})

test('本仓库的站点表都认得出来', async () => {
  const schema = await import('../packages/db/src/schema/index.ts')
  const found = siteTables(Object.values(schema))
  for (const table of ['user', 'account', 'verification', 'organization', 'studio_work'])
    assert.ok(found.has(table), table)
})

test('块注释里的示例不查，同一行注释之后的语句照查', () => {
  const insert = 'insert into organization (id) values (1)'
  assert.deepEqual(
    missingSite(`/*\n${insert}\n*/\nconst url = 'https://x' /* ${insert} */`, tables),
    [],
  )
  assert.deepEqual(missingSite(`/* 说明 */ sql\`${insert}\``, tables), [
    { line: 1, table: 'organization' },
  ])
  assert.deepEqual(missingSite(`const u = 'https://x'; sql\`${insert}\``, tables), [
    { line: 1, table: 'organization' },
  ])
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
    '/**\n * insert into organization (id) values (1)\n */',
    'foo() // insert into organization (id) values (1)',
    'insert into member (id,organization_id) values (1,2)',
  ])
    assert.deepEqual(missingSite(source, tables), [])
})

test('本仓库当前没有漏写 site 的插入', async () => {
  assert.deepEqual(await checkSqlSite(process.cwd()), [])
})
