import type { FreshSession } from '@xuanxue/auth'
import { getCreditBalance } from '@xuanxue/credits'
import { member, organization, user } from '@xuanxue/db'
import { newId } from '@xuanxue/shared'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAdminTestDb } from './admin-test-resources.ts'

// 登录后第一次打开页面时积分还没到账（openspec move-sign-in-near-database design 第 10 条）：从应用区、解锁报价、账户页
// 真正的入口打开，中间件、发放、每日积分与余额都用真实实现和真实数据库锁，只替换传输层、会话读取与付款配置。

type Next = (extra?: { context?: object }) => Promise<unknown>
type Step = (args: { data: unknown; context: object; next: Next }) => Promise<unknown>
interface Middleware {
  readonly before: readonly Middleware[]
  readonly run: Step
}

vi.mock('@tanstack/react-start', () => {
  const builder = (finish: (before: Middleware[], fn: never) => unknown) => {
    const before: Middleware[] = []
    const chain = {
      middleware: (list: Middleware[]) => {
        before.push(...list)
        return chain
      },
      validator: () => chain,
      inputValidator: () => chain,
      server: (fn: never) => finish(before, fn),
      handler: (fn: never) => finish(before, fn),
    }
    return chain
  }
  const flatten = (list: readonly Middleware[]): Middleware[] =>
    list.flatMap((item) => [...flatten(item.before), item])
  return {
    createMiddleware: () => builder((before, run: Step) => ({ before, run })),
    createServerFn: () =>
      builder((before, handler: (args: object) => Promise<unknown>) => {
        const steps = [...new Set(flatten(before))]
        return ({ data }: { data?: unknown } = {}) => {
          const run = (index: number, context: object): Promise<unknown> => {
            const step = steps[index]
            return step
              ? step.run({
                  data,
                  context,
                  next: (extra) => run(index + 1, { ...context, ...extra?.context }),
                })
              : handler({ data, context })
          }
          return run(0, {})
        }
      }),
  }
})
vi.mock('@tanstack/react-start/server', () => ({
  getRequest: () => new Request('https://ganjiday.com/app'),
  setResponseStatus: () => {},
}))
const state = vi.hoisted(() => ({
  fresh: undefined as unknown,
  runtime: undefined as unknown,
  grantFails: false,
}))
// 同一次请求里两处分别读会话，拿到的是两个对象
vi.mock('@xuanxue/auth', async (original) => ({
  ...(await original<typeof import('@xuanxue/auth')>()),
  requireFreshSession: async () => structuredClone(state.fresh),
}))
vi.mock('../src/features/i18n/session.server.ts', () => ({
  readRequestSession: async () => state.fresh,
}))
vi.mock('../src/server/runtime.ts', () => ({ getWebRuntime: () => state.runtime }))
vi.mock('../src/features/readings/availability.ts', () => ({
  loadReadingAvailability: async () => ({
    available: true,
    config: { enabled: true, credits: 15, modelKey: '', promptVersion: null },
  }),
  textChatAvailable: async () => true,
}))
vi.mock('../src/features/readings/public-deps.server.ts', () => ({
  publicAvailabilityDeps: () => ({}),
}))
vi.mock('../src/features/billing/customer-data.ts', async (original) => ({
  ...(await original<typeof import('../src/features/billing/customer-data.ts')>()),
  customerCatalog: async () => ({ plans: [], prices: [] }),
}))
vi.mock('@xuanxue/billing', async (original) => {
  const actual = await original<typeof import('@xuanxue/billing')>()
  return {
    ...actual,
    createPaymentRuntime: () => ({ readiness: {} }),
    grantSignupBonus: async (...args: Parameters<typeof actual.grantSignupBonus>) => {
      if (state.grantFails) throw new Error('grant failed')
      return actual.grantSignupBonus(...args)
    },
  }
})

import { checkReadingOffer } from '../src/features/readings/unlock-check.functions.ts'
import { getAccount } from '../src/features/settings/account.functions.ts'
import { getWorkspacePage } from '../src/features/workspace/workspace.functions.ts'

const db = createAdminTestDb()
const sql = db.$client
const ids: string[] = []
let pending: Promise<unknown>[] = []
let kv: Map<string, string>
afterAll(() => db.$client.end())
beforeEach(() => {
  state.grantFails = false
  pending = []
  kv = new Map()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  for (const id of ids.splice(0)) {
    await sql`delete from credit_daily_claim where user_id = ${id}`
    await sql`delete from credit_ledger where workspace_id = ${id}`
    await sql`delete from credit_grant where workspace_id = ${id}`
    await db.delete(member).where(eq(member.userId, id))
    await db.delete(organization).where(eq(organization.id, id))
    await db.delete(user).where(eq(user.id, id))
  }
})

/** 刚注册并登录的账户；`signedInAgo` 为会话已存在的毫秒数 */
async function visitor({ signedInAgo = 0 } = {}) {
  const id = newId()
  ids.push(id)
  const at = new Date(Date.now() - signedInAgo)
  const [account] = await db
    .insert(user)
    .values({
      id,
      site: 'east',
      name: 'Arrival',
      email: `${id}@credits-arrival.example.com`,
      emailVerified: true,
      updatedAt: at,
    })
    .returning()
  await db.insert(organization).values({ id, site: 'east', name: 'P', slug: id, isPersonal: true })
  await db.insert(member).values({ id: newId(), organizationId: id, userId: id, role: 'owner' })
  const session = { id: newId(), userId: id, createdAt: at, activeOrganizationId: null }
  state.fresh = { user: account, session: { ...session, impersonatedBy: null } } as FreshSession
  state.runtime = {
    // 与线上一样每次请求一个客户端，不和占住锁的连接共用
    db: createAdminTestDb(),
    auth: { site: 'east' },
    site: 'east',
    config: { APP_URL: 'https://ganjiday.com' },
    cache: {
      get: async (key: string) => kv.get(key) ?? null,
      put: async (key: string, value: string) => void kv.set(key, value),
      delete: async (key: string) => void kv.delete(key),
    },
    background: { waitUntil: (task: Promise<unknown>) => void pending.push(task) },
  }
  return id
}

/** 占住发放要拿的账户锁，返回放开它的函数 */
async function holdOwner(id: string) {
  let release = () => {}
  let locked = () => {}
  const ready = new Promise<void>((resolve) => {
    locked = resolve
  })
  const blocker = sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended(${`owner:${id}`}, 0))`
    locked()
    await new Promise<void>((resolve) => {
      release = resolve
    })
  })
  await ready
  return async () => {
    release()
    await blocker
    while (pending.length > 0) await pending.shift()
  }
}
const grants = async (id: string) =>
  (await sql`select source from credit_grant where workspace_id = ${id} order by source`).map(
    (row) => row.source,
  )

/** 每次打开都是新的请求：重新读出会话对象 */
const request = () => {
  state.fresh = structuredClone(state.fresh)
}
type Entry = (id: string) => Promise<{ creditsPending: boolean | undefined }>
const openApp: Entry = async (id) => {
  request()
  const page = await (getWorkspacePage as unknown as (args: object) => Promise<never>)({
    data: { slug: id },
  })
  return { creditsPending: (page as { creditsPending?: boolean }).creditsPending }
}
interface Offer {
  viewer: { balance: number; creditsPending?: boolean; signupBonusReason: string | null }
}
const openOffer = (id: string) => {
  request()
  return (checkReadingOffer as unknown as (args: object) => Promise<Offer>)({
    data: { kind: 'bazi-full', locale: 'zh-Hans', accountUserId: id, bonusReason: true },
  })
}
const entries: Record<string, Entry> = {
  应用区: openApp,
  解锁报价: async (id) => ({ creditsPending: (await openOffer(id)).viewer.creditsPending }),
}

/** 单个用例要等满 3 秒，再给本机忙时留余量；旧做法会一直等到放开锁 */
const HOLD_MS = 6_000

describe('登录后第一次打开时积分还没到账', () => {
  for (const [name, open] of Object.entries(entries))
    it(`${name}：注册赠送与每日积分合计最多等 3 秒，放开后各到账一次`, async () => {
      const id = await visitor()
      const release = await holdOwner(id)
      let done = false
      const opened = open(id).finally(() => {
        done = true
      })
      await new Promise((resolve) => setTimeout(resolve, HOLD_MS))
      const inTime = done
      await release()
      expect(inTime).toBe(true)
      expect((await opened).creditsPending).toBe(true)
      expect(await grants(id)).toEqual(['daily', 'signup'])
      expect((await open(id)).creditsPending).toBe(false)
      expect(await grants(id)).toEqual(['daily', 'signup'])
      expect((await getCreditBalance(db, id)).available).toBe(20)
    }, 30_000)

  it('当天的每日积分已检查过、注册赠送还没到账：报价说明还在到账，不给出没领到的原因', async () => {
    const id = await visitor()
    kv.set(`daily-credits:${id}:${new Date().toISOString().slice(0, 10)}:true`, 'checked')
    const release = await holdOwner(id)
    const offer = await openOffer(id)
    await release()
    expect(offer.viewer).toMatchObject({
      balance: 0,
      creditsPending: true,
      signupBonusReason: null,
    })
    const after = await openOffer(id)
    expect(after.viewer).toMatchObject({ creditsPending: false })
    expect(after.viewer.balance).toBeGreaterThanOrEqual(15)
  }, 30_000)

  it('发放确定失败不算还在到账，按数据库余额返回', async () => {
    const id = await visitor()
    state.grantFails = true
    // 首日每日积分到账 5，注册赠送没发成
    expect((await openOffer(id)).viewer).toMatchObject({ balance: 5, creditsPending: false })
  })

  it('账户页：还在到账时不显示领取按钮的状态，到账后是已领取', async () => {
    const id = await visitor()
    const open = () => {
      request()
      return (
        getAccount as unknown as () => Promise<{
          signupBonusPending: boolean
          signupBonusGranted: boolean
        }>
      )()
    }
    const release = await holdOwner(id)
    const page = await open()
    await release()
    expect(page).toMatchObject({ signupBonusPending: true, signupBonusGranted: false })
    expect(await open()).toMatchObject({ signupBonusPending: false, signupBonusGranted: true })
  }, 30_000)

  it('登录已久的用户：每日积分照旧等到办完', async () => {
    const id = await visitor({ signedInAgo: 60 * 60_000 })
    const release = await holdOwner(id)
    let done = false
    const opened = openApp(id).finally(() => {
      done = true
    })
    await new Promise((resolve) => setTimeout(resolve, 4_000))
    expect(done).toBe(false)
    await release()
    expect((await opened).creditsPending).toBe(false)
    expect(await grants(id)).toEqual(['daily'])
  }, 30_000)
})
