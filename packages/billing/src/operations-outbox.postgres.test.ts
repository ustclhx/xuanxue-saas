import { createDb, operationsOutbox } from '@xuanxue/db'
import { eq, like } from 'drizzle-orm'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import {
  flushOperationsOutbox,
  OUTBOX_LEASE_MS,
  OUTBOX_MAX_ATTEMPTS,
  stageOperationsNotice,
} from './operations-outbox.ts'

const url = process.env.BILLING_TEST_DATABASE_URL
if (
  !url ||
  (!/^\/xuanxue_wt_[a-z0-9_]+$/.test(new URL(url).pathname) &&
    !(process.env.CI && new URL(url).pathname === '/xuanxue_ci'))
)
  throw new Error('Operations outbox tests require an isolated billing database')
const db = createDb({ connectionString: url })
const migrator = createDb({ connectionString: process.env.MIGRATION_DATABASE_URL ?? '' })
// 本文件的行都用这个前缀；flush 处理全表，并行运行的其他文件的行由它们自己的断言负责
const prefix = `outbox-test-${crypto.randomUUID()}`
// 本文件的待发记录都挂在这个空间上，投递只领取它（测试范围）
const scopeWs = crypto.randomUUID()
const scope = { workspaceIds: [scopeWs] }
afterEach(async () => {
  await migrator.delete(operationsOutbox).where(like(operationsOutbox.sourceId, `${prefix}%`))
})
afterAll(async () => {
  await migrator.$client.end()
  await db.$client.end()
})

const notice = (suffix: string) => ({
  event: 'payment.unrecorded',
  sourceId: `${prefix}-${suffix}`,
  workspaceId: scopeWs,
  amount: 199,
  currency: 'USD',
})
async function row(sourceId: string) {
  const [found] = await db
    .select()
    .from(operationsOutbox)
    .where(eq(operationsOutbox.sourceId, sourceId))
  return found
}
const mine = (send: ReturnType<typeof vi.fn>) =>
  send.mock.calls.map(([value]) => value).filter((value) => value.sourceId.startsWith(prefix))

it('stages one row per dedupe key', async () => {
  await stageOperationsNotice(db, notice('a'))
  await stageOperationsNotice(db, notice('a'))
  const rows = await db
    .select()
    .from(operationsOutbox)
    .where(eq(operationsOutbox.sourceId, `${prefix}-a`))
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({
    status: 'pending',
    attempts: 0,
    dedupeKey: `payment.unrecorded:${prefix}-a`,
  })
})

it('claims rows so concurrent flushes send each notice once', async () => {
  await stageOperationsNotice(db, notice('b'))
  const now = new Date()
  const send = vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100))
  })
  await Promise.all([
    flushOperationsOutbox(db, now, send, undefined, { workspaceIds: scope.workspaceIds }),
    flushOperationsOutbox(db, now, send, undefined, { workspaceIds: scope.workspaceIds }),
  ])
  expect(mine(send)).toEqual([
    {
      event: 'payment.unrecorded',
      sourceId: `${prefix}-b`,
      workspaceId: scopeWs,
      amount: 199,
      currency: 'USD',
    },
  ])
  expect(await row(`${prefix}-b`)).toMatchObject({
    status: 'sent',
    attempts: 1,
    claimedUntil: null,
  })
})

it('retries a failed send after backoff and ends as dead after the attempt limit', async () => {
  await stageOperationsNotice(db, notice('c'))
  const now = new Date()
  const failing = vi.fn(async () => {
    throw new Error('queue unavailable')
  })
  const first = await flushOperationsOutbox(db, now, failing, undefined, {
    workspaceIds: scope.workspaceIds,
  })
  expect(first.failed.find((item) => item.dedupeKey.endsWith(`${prefix}-c`))).toMatchObject({
    dead: false,
  })
  const pending = await row(`${prefix}-c`)
  expect(pending).toMatchObject({ status: 'pending', attempts: 1, lastError: 'queue unavailable' })
  // 退避未到不再领取
  await flushOperationsOutbox(db, now, failing, undefined, { workspaceIds: scope.workspaceIds })
  expect(mine(failing)).toHaveLength(1)
  // 退避到期后成功
  const send = vi.fn(async () => {})
  await flushOperationsOutbox(db, new Date(now.getTime() + 2 * 3_600_000), send, undefined, {
    workspaceIds: scope.workspaceIds,
  })
  expect(mine(send)).toHaveLength(1)
  expect(await row(`${prefix}-c`)).toMatchObject({ status: 'sent', lastError: null })

  // 一直失败：达到上限转为终态 dead，留在表中、不再领取
  await stageOperationsNotice(db, notice('d'))
  await migrator
    .update(operationsOutbox)
    .set({ attempts: OUTBOX_MAX_ATTEMPTS - 1, nextAttemptAt: now })
    .where(eq(operationsOutbox.sourceId, `${prefix}-d`))
  const last = await flushOperationsOutbox(db, now, failing, undefined, {
    workspaceIds: scope.workspaceIds,
  })
  expect(last.failed.find((item) => item.dedupeKey.endsWith(`${prefix}-d`))).toMatchObject({
    dead: true,
  })
  expect(await row(`${prefix}-d`)).toMatchObject({ status: 'dead', attempts: OUTBOX_MAX_ATTEMPTS })
  const after = vi.fn(async () => {})
  await flushOperationsOutbox(db, new Date(now.getTime() + 30 * 86_400_000), after, undefined, {
    workspaceIds: scope.workspaceIds,
  })
  expect(mine(after)).toEqual([])
})

it('skips notices that no longer apply and reclaims rows whose sender stopped mid-way', async () => {
  await stageOperationsNotice(db, notice('e'))
  await stageOperationsNotice(db, notice('f'))
  const now = new Date()
  // f 已被领取但发送方中途退出（租约未结束）
  await migrator
    .update(operationsOutbox)
    .set({
      status: 'sending',
      attempts: 1,
      claimedUntil: new Date(now.getTime() + OUTBOX_LEASE_MS),
    })
    .where(eq(operationsOutbox.sourceId, `${prefix}-f`))
  const send = vi.fn(async () => {})
  await flushOperationsOutbox(db, now, send, async (value) => value.sourceId !== `${prefix}-e`, {
    workspaceIds: scope.workspaceIds,
  })
  expect(mine(send)).toEqual([])
  expect(await row(`${prefix}-e`)).toMatchObject({ status: 'skipped' })
  // 租约过后重新领取并发送
  await flushOperationsOutbox(db, new Date(now.getTime() + OUTBOX_LEASE_MS + 1), send, undefined, {
    workspaceIds: scope.workspaceIds,
  })
  expect(mine(send).map((value) => value.sourceId)).toEqual([`${prefix}-f`])
  expect(await row(`${prefix}-f`)).toMatchObject({ status: 'sent', attempts: 2 })
})
