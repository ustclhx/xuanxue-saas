import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getWebRuntime: vi.fn(),
  readRequestSession: vi.fn(),
  listDeletionRefundReminders: vi.fn(),
  viewerForUser: vi.fn(),
  loadAccount: vi.fn(),
  signupBonusState: vi.fn(),
  signupBonusConfig: vi.fn(),
  settleRecentSignIn: vi.fn(async () => ({ arrival: 'settled', deadline: null })),
  logWarn: vi.fn(),
}))

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => ({
    handler: (handler: unknown) => handler,
  }),
}))
vi.mock('@tanstack/react-start/server', () => ({
  getRequest: () => ({ headers: new Headers() }),
}))
vi.mock('@xuanxue/billing', () => ({
  listDeletionRefundReminders: mocks.listDeletionRefundReminders,
}))
vi.mock('@xuanxue/config', () => ({
  supportEmail: () => 'support@example.com',
}))
vi.mock('@xuanxue/shared/log', () => ({
  log: { warn: mocks.logWarn },
}))
vi.mock('../../paraglide/runtime.js', () => ({
  getLocale: () => 'en',
}))
vi.mock('../../server/login-redirect.server.ts', () => ({
  loginRedirect: (path: string) => new Error(`redirect:${path}`),
}))
vi.mock('../../server/runtime.ts', () => ({
  getWebRuntime: mocks.getWebRuntime,
}))
vi.mock('../../server/template-config.ts', () => ({
  templateConfig: {
    billing: { enabled: false, refundWindowDays: 14 },
  },
}))
vi.mock('../../server/workspace-data.ts', () => ({
  viewerForUser: mocks.viewerForUser,
}))
vi.mock('../billing/signup-eligibility.ts', () => ({
  signupBonusState: mocks.signupBonusState,
  signupBonusConfig: mocks.signupBonusConfig,
}))
vi.mock('../billing/signup-settle.server.ts', () => ({
  settleRecentSignIn: mocks.settleRecentSignIn,
}))
vi.mock('../i18n/session.server.ts', () => ({
  readRequestSession: mocks.readRequestSession,
}))
vi.mock('./account.ts', () => ({
  loadAccount: mocks.loadAccount,
}))

const { getAccount } = await import('./account.functions.ts')
type Handler = () => Promise<Record<string, unknown>>

function setupBaseAccount() {
  const user = { id: 'u1', name: 'Alice', email: 'alice@example.com' }
  const db = {
    query: {
      organization: {
        findFirst: vi.fn().mockResolvedValue({ slug: 'alice-space' }),
      },
    },
  }
  mocks.getWebRuntime.mockReturnValue({ db, auth: {} })
  mocks.readRequestSession.mockResolvedValue({ user })
  mocks.loadAccount.mockResolvedValue({
    user,
    hasPassword: true,
    twoFactorAvailable: true,
    locales: ['en'],
  })
  mocks.signupBonusState.mockResolvedValue({
    credits: 100,
    granted: false,
    reason: null,
  })
  return { db, user }
}

afterEach(() => vi.clearAllMocks())

describe('getAccount 页头访客信息', () => {
  it('正常返回服务端 viewer 供 /account 页头首帧直出', async () => {
    setupBaseAccount()
    const viewer = {
      signedIn: true as const,
      userId: 'u1',
      name: 'Alice',
      spaces: [{ id: 'w1', name: 'Space A', slug: 'alice-space', isPersonal: true }],
    }
    mocks.viewerForUser.mockResolvedValueOnce(viewer)

    const result = await (getAccount as unknown as Handler)()
    expect(result.viewer).toEqual(viewer)
    expect(result.user).toMatchObject({ id: 'u1', email: 'alice@example.com' })
    expect(mocks.logWarn).not.toHaveBeenCalled()
  })

  it('viewerForUser 查询失败时不拖垮 /account，返回 viewer 为 undefined 并记告警', async () => {
    setupBaseAccount()
    const error = new Error('connection reset')
    mocks.viewerForUser.mockRejectedValueOnce(error)

    const result = await (getAccount as unknown as Handler)()
    expect(result.viewer).toBeUndefined()
    expect(result.user).toMatchObject({ id: 'u1', email: 'alice@example.com' })
    expect(result.deletionRefunds).toMatchObject({ billingHref: '/app/alice-space/billing' })
    expect(result.supportEmail).toBe('support@example.com')
    expect(mocks.logWarn).toHaveBeenCalledWith('account.viewer_load_failed', { error })
  })
})
