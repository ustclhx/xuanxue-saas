import {
  getCreditBalance,
  getCreditBatches,
  getCreditLedger,
  getCreditSummary,
} from '@xuanxue/credits'
import { type Database, scoped } from '@xuanxue/db'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { creditPageSchema, customerBilling, customerUsage } from './customer-data.ts'

vi.mock('@xuanxue/credits', () => ({
  getCreditBalance: vi.fn(),
  getCreditSummary: vi.fn(async () => ({
    subscription: { total: 0, currentPeriod: 0 },
    purchase: 12,
    free: { signup: 0, daily: 0, total: 0 },
    other: 0,
    available: 12,
  })),
  getCreditBatches: vi.fn(),
  getCreditLedger: vi.fn(),
}))
vi.mock('@xuanxue/entitlements', async (original) => ({
  ...(await original<typeof import('@xuanxue/entitlements')>()),
  getEntitlements: vi.fn(async () => ({ key: 'free' })),
}))
vi.mock('@xuanxue/db', async (original) => ({
  ...(await original<typeof import('@xuanxue/db')>()),
  scoped: vi.fn(),
}))
const db = {} as Database
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getCreditLedger).mockResolvedValue({ items: [], nextCursor: null })
  vi.mocked(getCreditBalance).mockResolvedValue({ available: 12, held: 2, debt: 0 })
  vi.mocked(getCreditBatches).mockResolvedValue({ items: [], nextCursor: null })
})
describe('customer data visibility', () => {
  it('filters ordinary member activity by authenticated identity and never reads workspace balance or batches', async () => {
    const page = await customerUsage(
      db,
      'workspace',
      'fresh-user',
      'member',
      { limit: 25 },
      'batches',
    )
    expect(getCreditLedger).toHaveBeenCalledWith(db, 'workspace', {
      limit: 25,
      userId: 'fresh-user',
    })
    expect(getCreditBalance).not.toHaveBeenCalled()
    expect(getCreditBatches).not.toHaveBeenCalled()
    expect(page.balance).toBeNull()
    expect(page.batches).toBeNull()
  })
  it('allows admins to read workspace credit activity', async () => {
    const page = await customerUsage(
      db,
      'workspace',
      'fresh-admin',
      'admin',
      { limit: 25 },
      'ledger',
    )
    expect(getCreditLedger).toHaveBeenCalledWith(db, 'workspace', { limit: 25, offset: 0 })
    expect(page.balance).toEqual({ available: 12, held: 2, debt: 0 })
  })
  it('pages by offset and never returns batch numbers, references or unregistered values', async () => {
    // 26 批：第一页 25 批时下一页游标带第 25 批的真实编号，接口只能回「下一页从第 25 条开始」
    const batchId = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`
    const batch = (n: number, extra: Record<string, unknown> = {}) => ({
      id: batchId(n),
      source: 'signup',
      amount: n,
      remaining: n,
      status: 'active',
      expiresAt: null,
      ...extra,
    })
    vi.mocked(getCreditLedger).mockResolvedValue({
      items: [
        {
          id: 'ledger-uuid-1',
          type: 'consume',
          delta: -2,
          grantId: batchId(3),
          refType: 'ai_message',
          refId: 'msg-uuid',
          createdAt: new Date(0),
        },
        {
          id: 'ledger-uuid-2',
          type: 'mystery_type',
          delta: 5,
          grantId: batchId(4),
          refType: 'constructor',
          refId: null,
          createdAt: new Date(0),
        },
        {
          id: 'ledger-uuid-3',
          type: 'grant',
          delta: 5,
          grantId: null,
          refType: null,
          refId: null,
          createdAt: new Date(0),
        },
      ],
      nextCursor: { createdAt: '2026-01-01T00:00:00.123456Z', id: 'ledger-uuid-3' },
    } as unknown as Awaited<ReturnType<typeof getCreditLedger>>)
    vi.mocked(getCreditBatches)
      .mockResolvedValueOnce({
        items: Array.from({ length: 25 }, (_, i) =>
          i === 1
            ? batch(i + 1, { source: 'mystery_source', status: 'mystery_status' })
            : batch(i + 1),
        ),
        nextCursor: { createdAt: '2026-01-01T00:00:00.123456Z', id: batchId(25) },
      } as unknown as Awaited<ReturnType<typeof getCreditBatches>>)
      .mockResolvedValueOnce({
        items: [batch(26)],
        nextCursor: null,
      } as unknown as Awaited<ReturnType<typeof getCreditBatches>>)
    const first = await customerUsage(
      db,
      'workspace',
      'owner-user',
      'owner',
      { limit: 25 },
      'ledger',
    )
    expect(getCreditBatches).toHaveBeenLastCalledWith(db, 'workspace', { limit: 25 })
    expect(first.ledger.items.map((item) => [item.type, item.detail])).toEqual([
      ['consume', 'ai_message'],
      [null, null],
      ['grant', null],
    ])
    expect(first.ledger.next).toBe(3)
    expect(first.batches?.items).toHaveLength(25)
    expect(first.batches?.items[1]).toMatchObject({ source: null, status: null })
    expect(first.batches?.next).toBe(25)
    const second = await customerUsage(
      db,
      'workspace',
      'owner-user',
      'owner',
      { limit: 25, offset: 25 },
      'batches',
    )
    expect(getCreditBatches).toHaveBeenLastCalledWith(db, 'workspace', { limit: 25, offset: 25 })
    expect(second.batches?.items.map((item) => item.amount)).toEqual([26])
    expect(second.batches?.next).toBeNull()
    for (const page of [first, second]) {
      const json = JSON.stringify(page)
      for (const internal of [
        '00000000-0000-7000-8000',
        'ledger-uuid',
        'msg-uuid',
        'mystery',
        'refId',
        'grantId',
        'refType',
        'nextCursor',
      ])
        expect(json).not.toContain(internal)
    }
  })
  it.each(['member', 'admin'])('does not query payment or refund history for %s', async (role) => {
    const select = vi.fn(() => ({
      innerJoin: () => ({
        innerJoin: () => ({ orderBy: () => ({ limit: async () => [] }) }),
        orderBy: () => Object.assign(Promise.resolve([]), { limit: async () => [] }),
      }),
    }))
    vi.mocked(scoped).mockReturnValue({ select } as unknown as ReturnType<typeof scoped>)
    const page = await customerBilling(db, 'workspace', role, 3)
    expect(select).toHaveBeenCalledTimes(role === 'member' ? 1 : 2)
    expect(page.summary === null).toBe(role === 'member')
    expect(getCreditSummary).toHaveBeenCalledTimes(role === 'member' ? 0 : 1)
    expect(page.payments).toEqual([])
    expect(page.refunds).toEqual([])
  })
  it('bounds history in the database and queries current subscriptions separately', async () => {
    const features = {
      models: [],
      maxConcurrentTasks: 3,
      maxSeats: 1,
      storageGb: 5,
      publicApi: false,
      priorityQueue: false,
      watermark: true,
    }
    const active = {
      id: 'older-active',
      provider: 'stripe',
      planPriceId: 'price',
      name: 'Pro',
      plan: { key: 'pro', sort: 10, features },
      pastDueSince: null,
      status: 'active',
      currentPeriodEnd: new Date('2099-01-01Z'),
      cancelAtPeriodEnd: false,
    }
    const history = Array.from({ length: 50 }, (_, i) => ({
      ...active,
      id: `ended-${i}`,
      status: 'expired',
      currentPeriodEnd: new Date(0),
    }))
    const limit = vi.fn(async () => history)
    const select = vi
      .fn()
      .mockReturnValueOnce({
        // 历史查询额外 join plan_price 取价格快照（项目扩展）
        innerJoin: () => ({ innerJoin: () => ({ orderBy: () => ({ limit }) }) }),
      })
      .mockReturnValueOnce({ innerJoin: () => ({ orderBy: async () => [active] }) })
    vi.mocked(scoped).mockReturnValue({ select } as unknown as ReturnType<typeof scoped>)
    const page = await customerBilling(db, 'workspace', 'admin', 3)
    expect(limit).toHaveBeenCalledWith(50)
    expect(select).toHaveBeenCalledTimes(2)
    expect(select.mock.calls[1]?.[1]).toHaveProperty('where')
    expect(page.subscriptions).toHaveLength(50)
    expect(page.summary?.currentSubscription?.id).toBe('older-active')
    expect(page.summary?.nextRenewalAt).toEqual(active.currentPeriodEnd)
  })

  it('accepts only a page size and a starting position', () => {
    expect(creditPageSchema.parse({ limit: 100, offset: 25 })).toEqual({ limit: 100, offset: 25 })
    expect(creditPageSchema.parse({})).toEqual({ limit: 25, offset: 0 })
    expect(creditPageSchema.safeParse({ limit: 101 }).success).toBe(false)
    expect(creditPageSchema.safeParse({ limit: 0 }).success).toBe(false)
    expect(creditPageSchema.safeParse({ offset: -1 }).success).toBe(false)
    // 旧的游标参数不再接受成翻页依据
    expect(
      creditPageSchema.parse({ cursor: { createdAt: '2026-10-04T09:00:00Z', id: 'x' } }),
    ).toEqual({ limit: 25, offset: 0 })
  })
})
