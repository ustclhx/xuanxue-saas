import type { CreateAuthDeps } from '@xuanxue/auth'
import type { Database } from '@xuanxue/db'
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  template: {
    billing: { enabled: false },
    credits: { enabled: false, dailyEnabled: false },
    ai: { text: { enabled: false } },
  },
  auth: vi.fn((_env: unknown, _db: unknown, deps: CreateAuthDeps) => deps),
  grant: vi.fn(),
  has: vi.fn(async () => false),
  daily: vi.fn(),
}))
vi.mock('./template-config.ts', () => ({ templateConfig: mocks.template }))
vi.mock('@xuanxue/auth', () => ({ createAuth: mocks.auth }))
vi.mock('@xuanxue/billing', () => ({
  grantSignupBonus: mocks.grant,
  hasSignupBonus: mocks.has,
}))
vi.mock('@xuanxue/credits', () => ({ grantDailyCredits: mocks.daily }))
// 注册赠送资格按数据库中的注册时间判断（signup-eligibility.ts），这里只验证开关
vi.mock('../features/billing/signup-eligibility.ts', () => ({
  signupBonusConfig: vi.fn(async () => ({ signupBonusCredits: 15 })),
  signupBonusCreditsFor: (at: Date) =>
    mocks.template.credits.enabled && at >= new Date('2026-11-18') ? 15 : 0,
}))
vi.mock('@tanstack/react-start', () => ({
  createMiddleware: () => ({ server: (handler: unknown) => handler }),
}))
const status = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-start/server', () => ({ setResponseStatus: status }))

import { createAfterResponse } from './after-response.ts'
import { createWebAuth } from './auth.ts'
import {
  rejectWithoutAiText,
  rejectWithoutFeature,
  requireFeature,
  withAiText,
  withBilling,
  withCredits,
} from './feature-gates.ts'
import { resolveWorkspaceMaxSeats } from './workspace-data.ts'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.template.billing.enabled = false
  mocks.template.credits.enabled = false
  mocks.template.credits.dailyEnabled = false
  mocks.template.ai.text.enabled = false
})

it('resolves workspace membership seats without billing plans or seed when billing is disabled', async () => {
  const sql = {
    unsafe: vi.fn(() => {
      throw new Error('Billing tables must not be read')
    }),
  }
  await expect(resolveWorkspaceMaxSeats('workspace', sql)).resolves.toBeNull()
  expect(sql.unsafe).not.toHaveBeenCalled()
})

/** 装配认证并返回传给 createAuth 的回调；`finish` 模拟响应返回，等响应之后的发放做完 */
function authWithCredits() {
  const pending: Promise<unknown>[] = []
  const afterResponse = createAfterResponse({ waitUntil: (task) => void pending.push(task) })
  const deps = createWebAuth(
    { APP_URL: 'https://example.test', BETTER_AUTH_SECRET: 'fixture' },
    {} as Database,
    { site: 'west', sendEmail: vi.fn(), afterResponse },
  ) as unknown as CreateAuthDeps
  const finish = () => {
    afterResponse.start()
    return Promise.all(pending)
  }
  return { deps, finish }
}
const verified = { id: 'user', email: 'user@example.test' }
const afterCutoff = new Date('2026-12-01T00:00:00Z')

it('keeps authentication configured and skips default credit grants after email verification', async () => {
  const off = authWithCredits()
  expect(off.deps.config).toBe(mocks.template)
  off.deps.onEmailVerified?.(verified)
  off.deps.onSignedIn?.({ id: 'user', createdAt: afterCutoff })
  await off.finish()
  expect(mocks.grant).not.toHaveBeenCalled()
  mocks.template.credits.enabled = true
  const on = authWithCredits()
  on.deps.onEmailVerified?.(verified)
  await on.finish()
  expect(mocks.grant).toHaveBeenCalledOnce()
  expect(mocks.daily).not.toHaveBeenCalled()
})

it('「版本 B」首日积分在响应返回之后才发：先每日再注册赠送，每日失败不影响注册赠送', async () => {
  mocks.template.credits.enabled = true
  mocks.template.credits.dailyEnabled = true
  mocks.daily.mockRejectedValueOnce(new Error('db down'))
  const { deps, finish } = authWithCredits()
  deps.onEmailVerified?.(verified)
  // 注册与登录在同一请求里完成，只登记一次
  deps.onSignedIn?.({ id: 'user', createdAt: afterCutoff })
  expect(mocks.daily).not.toHaveBeenCalled()
  expect(mocks.grant).not.toHaveBeenCalled()
  await finish()
  expect(mocks.daily).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ userId: 'user', enabled: true }),
  )
  expect(mocks.grant).toHaveBeenCalledOnce()
  expect(mocks.daily.mock.invocationCallOrder[0]).toBeLessThan(
    mocks.grant.mock.invocationCallOrder[0] ?? 0,
  )
})

it('登录补发：老账户不查库，新账户只补注册赠送，补发失败不抛出', async () => {
  mocks.template.credits.enabled = true
  mocks.template.credits.dailyEnabled = true
  const old = authWithCredits()
  old.deps.onSignedIn?.({ id: 'user', createdAt: new Date('2026-11-01T00:00:00Z') })
  await old.finish()
  expect(mocks.has).not.toHaveBeenCalled()

  mocks.has.mockResolvedValueOnce(true)
  const claimed = authWithCredits()
  claimed.deps.onSignedIn?.({ id: 'user', createdAt: afterCutoff })
  await claimed.finish()
  expect(mocks.grant).not.toHaveBeenCalled()

  mocks.grant.mockRejectedValueOnce(new Error('db down'))
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const failing = authWithCredits()
  failing.deps.onSignedIn?.({ id: 'user', createdAt: afterCutoff })
  await expect(failing.finish()).resolves.toEqual([false])
  expect(errors.mock.calls.flat().join('\n')).toContain('credits.signup.grant_failed')
  expect(mocks.daily).not.toHaveBeenCalled()
})

it('denies disabled billing and credits entrypoints with 404', () => {
  for (const feature of ['billing', 'credits'] as const) {
    expect(() => requireFeature(feature)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND', status: 404 }),
    )
    mocks.template[feature].enabled = true
    expect(() => requireFeature(feature)).not.toThrow()
  }
})

// server function 抛错时框架默认回 HTTP 200（错误放在响应体），文字对话关闭时必须先把响应状态设成 404
it('rejects AI text server functions with an HTTP 404 status unless billing and AI text are both on', async () => {
  for (const [billing, text] of [
    [false, false],
    [true, false],
    [false, true],
  ] as const) {
    status.mockClear()
    mocks.template.billing.enabled = billing
    mocks.template.ai.text.enabled = text
    await expect(rejectWithoutAiText()).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 })
    expect(status).toHaveBeenCalledWith(404)
    const next = vi.fn(async () => 'next')
    await expect(
      (withAiText as unknown as (ctx: { next: typeof next }) => Promise<unknown>)({ next }),
    ).rejects.toMatchObject({ status: 404 })
    expect(next).not.toHaveBeenCalled()
  }
  status.mockClear()
  mocks.template.billing.enabled = true
  mocks.template.ai.text.enabled = true
  await expect(rejectWithoutAiText()).resolves.toBeUndefined()
  expect(status).not.toHaveBeenCalled()
})

it('计费、积分关闭时 server function 中间件同样设 HTTP 404 再拒绝', async () => {
  for (const [feature, middleware] of [
    ['billing', withBilling],
    ['credits', withCredits],
  ] as const) {
    status.mockClear()
    mocks.template[feature].enabled = false
    const next = vi.fn(async () => 'next')
    await expect(
      (middleware as unknown as (ctx: { next: typeof next }) => Promise<unknown>)({ next }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 })
    expect(status).toHaveBeenCalledWith(404)
    expect(next).not.toHaveBeenCalled()
    mocks.template[feature].enabled = true
    status.mockClear()
    await expect(rejectWithoutFeature(feature)).resolves.toBeUndefined()
    expect(status).not.toHaveBeenCalled()
  }
})
