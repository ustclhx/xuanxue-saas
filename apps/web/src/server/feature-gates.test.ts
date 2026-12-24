import type { CreateAuthDeps } from '@xuanxue/auth'
import type { Database } from '@xuanxue/db'
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  template: {
    billing: { enabled: false },
    credits: { enabled: false, dailyEnabled: false },
    ai: { text: { enabled: false } },
  },
  /** 认证库处理请求时触发的回调，由各用例指定 */
  during: (_deps: CreateAuthDeps): void => {},
  auth: vi.fn((_env: unknown, _db: unknown, deps: CreateAuthDeps) => ({
    deps,
    handler: async () => {
      mocks.during(deps)
      return new Response('ok')
    },
  })),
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
  signupBonusCreditsFor: (at: Date) =>
    mocks.template.credits.enabled && at >= new Date('2026-11-18') ? 15 : 0,
}))
vi.mock('@tanstack/react-start', () => ({
  createMiddleware: () => ({ server: (handler: unknown) => handler }),
}))
const status = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-start/server', () => ({ setResponseStatus: status }))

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

const waitUntil = vi.fn((_task: Promise<unknown>) => {})
/** 装配认证并处理一次请求：`during` 模拟认证库在处理中触发的回调 */
async function authRequest(during: (deps: CreateAuthDeps) => void = () => {}) {
  mocks.during = during
  const auth = createWebAuth(
    { APP_URL: 'https://example.test', BETTER_AUTH_SECRET: 'fixture' },
    {} as Database,
    { site: 'west', background: { waitUntil }, sendEmail: vi.fn() },
  )
  const response = await auth.handler(new Request('https://example.test/api/auth/ok'))
  return { auth: auth as unknown as { deps: CreateAuthDeps }, response }
}
const user = { id: 'user', createdAt: new Date('2026-12-01T00:00:00Z') }
const verified = { ...user, email: 'user@example.test' }

it('keeps authentication configured and skips default credit grants after email verification', async () => {
  const off = await authRequest((deps) => {
    deps.onEmailVerified?.(verified)
    deps.onSignedIn?.(user)
  })
  expect(off.auth.deps.config).toBe(mocks.template)
  expect(mocks.grant).not.toHaveBeenCalled()
  mocks.template.credits.enabled = true
  await authRequest((deps) => deps.onEmailVerified?.(verified))
  expect(mocks.grant).toHaveBeenCalledOnce()
  expect(mocks.daily).not.toHaveBeenCalled()
})

it('「版本 B」首日积分在认证处理完、返回之前发：先每日再注册赠送，每日失败不影响注册赠送', async () => {
  mocks.template.credits.enabled = true
  mocks.template.credits.dailyEnabled = true
  mocks.daily.mockRejectedValueOnce(new Error('db down'))
  await authRequest((deps) => {
    deps.onEmailVerified?.(verified)
    // 注册与登录在同一请求里完成，只发一次；会话还没写完，这时不发
    deps.onSignedIn?.(user)
    expect(mocks.daily).not.toHaveBeenCalled()
  })
  expect(mocks.daily).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ userId: 'user', enabled: true }),
  )
  expect(mocks.grant).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ userId: 'user', config: { signupBonusCredits: 15 } }),
  )
  expect(mocks.has).not.toHaveBeenCalled()
  expect(mocks.daily.mock.invocationCallOrder[0]).toBeLessThan(
    mocks.grant.mock.invocationCallOrder[0] ?? 0,
  )
})

it('登录补发：老账户不查库，已领到的只查一次，补发失败照常返回', async () => {
  mocks.template.credits.enabled = true
  mocks.template.credits.dailyEnabled = true
  await authRequest((deps) =>
    deps.onSignedIn?.({ id: 'user', createdAt: new Date('2026-11-01T00:00:00Z') }),
  )
  expect(mocks.has).not.toHaveBeenCalled()

  mocks.has.mockResolvedValueOnce(true)
  await authRequest((deps) => deps.onSignedIn?.(user))
  expect(mocks.has).toHaveBeenCalledOnce()
  expect(mocks.grant).not.toHaveBeenCalled()

  mocks.grant.mockRejectedValueOnce(new Error('db down'))
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { response } = await authRequest((deps) => deps.onSignedIn?.(user))
  expect(response.status).toBe(200)
  expect(errors.mock.calls.flat().join('\n')).toContain('credits.signup.grant_failed')
  expect(mocks.daily).not.toHaveBeenCalled()
})

it('发放总时限 3 秒，多笔合计；到点先返回，剩下的由登记的任务做完；按时发完时不留计时器', async () => {
  mocks.template.credits.enabled = true
  mocks.template.credits.dailyEnabled = true
  vi.useFakeTimers()
  try {
    const later = (ms: number) => () => new Promise<void>((resolve) => setTimeout(resolve, ms))
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
    // 每笔各 2 秒：单笔都没超，合计超了
    mocks.daily.mockImplementationOnce(later(2000))
    let granted = false
    mocks.grant.mockImplementationOnce(async () => {
      await later(2000)()
      granted = true
    })
    let returned = false
    const request = authRequest((deps) => deps.onEmailVerified?.(verified)).then((result) => {
      returned = true
      return result
    })
    await vi.advanceTimersByTimeAsync(2999)
    expect(returned).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect((await request).response.status).toBe(200)
    expect(granted).toBe(false)
    expect(warnings.mock.calls.flat().join('\n')).toContain('credits.sign_in.deferred')
    expect(waitUntil).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1000)
    await waitUntil.mock.calls[0]?.[0]
    expect(granted).toBe(true)

    warnings.mockClear()
    await authRequest((deps) => deps.onEmailVerified?.(verified))
    expect(vi.getTimerCount()).toBe(0)
    expect(warnings).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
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
