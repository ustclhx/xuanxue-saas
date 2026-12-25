/// <reference types="node" />

import { env } from 'cloudflare:workers'
import { connect } from 'node:net'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createDb, type DatabasePoolOptions, setting } from '../src/index.ts'

const UPGRADE_HINT =
  '带参数的查询又要先问参数类型、多跑一趟，页面等数据库的时间会翻倍。多半是升级了 postgres 或 drizzle-orm、' +
  'patches/postgres@<版本>.patch 没有生效：按 docs/third-party.md「依赖补丁」把补丁移植到新版本，' +
  '并更新 pnpm-workspace.yaml 的 patchedDependencies；上游已修好时，确认本测试在没有补丁时也通过，再删掉补丁。'
const QUEUE_HINT =
  '带参数的查询还没等到结果，后面又接着发了一条：同时发出的查询会挤在一个连接上排队，反而更慢。' +
  '见 docs/third-party.md「依赖补丁」，保留补丁里 execute() 的那处改动。'

/** 记录每一趟发出的内容：收到过数据库的回答之后再发，才算新的一趟。 */
function recordTrips() {
  const trips: Uint8Array[][] = []
  let answered = true
  const socket = ({ host, port }: { host: string[]; port: number[] }) =>
    new Promise((resolve, reject) => {
      const tcp = connect(port[0] ?? 5432, host[0] ?? 'localhost')
      const write = tcp.write.bind(tcp) as (data: Uint8Array, done?: () => void) => boolean
      tcp.write = ((data: Uint8Array, done?: () => void) => {
        if (answered) trips.push([])
        answered = false
        trips.at(-1)?.push(new Uint8Array(data))
        return write(data, done)
      }) as typeof tcp.write
      tcp.on('data', () => {
        answered = true
      })
      tcp.once('error', reject)
      tcp.once('connect', () => resolve(tcp))
    })
  // postgres.js 支持自带 socket，但类型定义里没有这一项
  const options = { max: 1, socket } as DatabasePoolOptions
  return { trips, options }
}

/** 一趟里有几条查询：数前端消息中的 Execute（E）。 */
function executes(trip: Uint8Array[]): number {
  const bytes = Buffer.concat(trip)
  let count = 0
  for (let at = 0; at < bytes.length; at += 1 + bytes.readUInt32BE(at + 1)) {
    if (bytes[at] === 0x45) count += 1
  }
  return count
}

// 在 workerd 里跑，测的是线上用的 postgres.js 构建（cf/）。
describe('查询往返次数', () => {
  async function open() {
    const { trips, options } = recordTrips()
    const db = createDb(env.HYPERDRIVE, options)
    // 建立连接不计入
    await db.execute(sql`select 1`)
    trips.length = 0
    return { db, trips }
  }

  it('每条带参数的 Drizzle 查询只跑一趟，含第一次执行和事务内', async () => {
    const { db, trips } = await open()
    const query = (key: string) =>
      db
        .select()
        .from(setting)
        .where(sql`${setting.key} = ${key} and ${setting.updatedAt} < ${new Date().toISOString()}`)

    await query('roundtrip.first')
    expect(trips.length, UPGRADE_HINT).toBe(1)
    await query('roundtrip.second')
    expect(trips.length, UPGRADE_HINT).toBe(2)

    trips.length = 0
    await db.transaction(async (tx) => {
      await tx.execute(sql`select ${'a'}::text, ${1}::int, ${true}::boolean, ${null}::uuid`)
    })
    // begin、查询、commit
    expect(trips.length, UPGRADE_HINT).toBe(3)
  })

  it('同一连接上，带参数的查询拿到结果后才发下一条', async () => {
    const { db, trips } = await open()
    const rows = await Promise.all(
      [1, 2, 3].map((n) => db.execute<{ n: number }>(sql`select ${n}::int as n`)),
    )
    expect(rows.map(([row]) => row?.n)).toEqual([1, 2, 3])
    // 只问类型的那一趟没有 Execute，由上一个用例管
    expect(trips.map(executes).filter(Boolean), QUEUE_HINT).toEqual([1, 1, 1])
  })
})
