import { AppError } from '@xuanxue/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  viewerIsPlatformAdmin: vi.fn<() => Promise<boolean>>(),
  readingEvalPassed: vi.fn<(kind: string, locale: string) => boolean>(),
  loadReadingAvailability: vi.fn(),
  textChatAvailable: vi.fn<() => Promise<boolean>>(),
  publicAvailabilityDeps: vi.fn(),
  getWebRuntime: vi.fn(),
  createPaymentRuntime: vi.fn(),
  customerCatalog: vi.fn(),
  readRequestSession: vi.fn(),
  settleRecentSignIn: vi.fn(async () => {}),
  checkDailyCredits: vi.fn(),
  getRequest: vi.fn(),
}))

vi.mock('@tanstack/react-start/server', () => ({
  getRequest: mocks.getRequest,
}))

vi.mock('@xuanxue/billing', () => ({
  createPaymentRuntime: mocks.createPaymentRuntime,
}))

vi.mock('../../server/runtime.ts', () => ({
  getWebRuntime: mocks.getWebRuntime,
}))

vi.mock('../billing/customer-data.ts', () => ({
  customerCatalog: mocks.customerCatalog,
}))

vi.mock('../billing/signup-settle.server.ts', () => ({
  settleRecentSignIn: mocks.settleRecentSignIn,
}))

vi.mock('../credits/daily.server.ts', () => ({
  checkDailyCredits: mocks.checkDailyCredits,
}))

vi.mock('../i18n/session.server.ts', () => ({
  readRequestSession: mocks.readRequestSession,
}))

vi.mock('./availability.ts', () => ({
  loadReadingAvailability: mocks.loadReadingAvailability,
  textChatAvailable: mocks.textChatAvailable,
}))

vi.mock('./catalog.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./catalog.ts')>()
  return {
    ...actual,
    readingEvalPassed: mocks.readingEvalPassed,
  }
})

vi.mock('./public-deps.server.ts', () => ({
  publicAvailabilityDeps: mocks.publicAvailabilityDeps,
}))

vi.mock('./viewer-admin.server.ts', () => ({
  viewerIsPlatformAdmin: mocks.viewerIsPlatformAdmin,
}))

const { loadReadingOffer, UNAVAILABLE_OFFER } = await import('./offer.server.ts')

const fakeDeps = { settings: {}, db: {}, aiEnv: null }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.publicAvailabilityDeps.mockReturnValue(fakeDeps)
  mocks.viewerIsPlatformAdmin.mockResolvedValue(true)
  mocks.readingEvalPassed.mockReturnValue(true)
  mocks.loadReadingAvailability.mockResolvedValue({
    available: true,
    blocker: null,
    config: { enabled: true, credits: 100, modelKey: 'deepseek-flash', promptVersion: null },
    model: null,
  })
  mocks.textChatAvailable.mockResolvedValue(true)
  mocks.getWebRuntime.mockReturnValue({
    config: {},
    cache: {},
    db: {},
    auth: {},
    site: 'west',
  })
  mocks.createPaymentRuntime.mockReturnValue({ readiness: {} })
  mocks.customerCatalog.mockResolvedValue({ plans: [], prices: [] })
  mocks.getRequest.mockReturnValue({ headers: new Headers() })
  mocks.readRequestSession.mockRejectedValue(
    new AppError('SESSION_REQUIRED', 'session required', { status: 401 }),
  )
})

describe('loadReadingOffer 访客报价与管理员预览边界', () => {
  it('session: null 时不调用 viewerIsPlatformAdmin，且未通过评测的类型×语言按公开规则返回不可用', async () => {
    mocks.readingEvalPassed.mockReturnValue(false)

    const offer = await loadReadingOffer(
      { kind: 'numerology-full', locale: 'en' },
      { session: null },
    )

    expect(mocks.viewerIsPlatformAdmin).not.toHaveBeenCalled()
    expect(mocks.loadReadingAvailability).not.toHaveBeenCalled()
    expect(mocks.readRequestSession).not.toHaveBeenCalled()
    expect(mocks.checkDailyCredits).not.toHaveBeenCalled()
    expect(offer).toEqual(UNAVAILABLE_OFFER)
  })

  it('session: null 且通过评测时仍不探测管理员，以 adminPreview: false 读取公开报价', async () => {
    const offer = await loadReadingOffer(
      { kind: 'numerology-full', locale: 'en' },
      { session: null },
    )

    expect(mocks.viewerIsPlatformAdmin).not.toHaveBeenCalled()
    expect(mocks.loadReadingAvailability).toHaveBeenCalledWith(fakeDeps, 'numerology-full', {
      adminPreview: false,
    })
    expect(mocks.readRequestSession).not.toHaveBeenCalled()
    expect(mocks.checkDailyCredits).not.toHaveBeenCalled()
    expect(offer.available).toBe(true)
    expect(offer.viewer).toBeNull()
  })

  it("session: 'optional' 时仍探测平台管理员，管理员可预览未通过评测的类型×语言", async () => {
    mocks.readingEvalPassed.mockReturnValue(false)
    mocks.viewerIsPlatformAdmin.mockResolvedValue(true)

    const offer = await loadReadingOffer(
      { kind: 'numerology-full', locale: 'en' },
      { session: 'optional' },
    )

    expect(mocks.viewerIsPlatformAdmin).toHaveBeenCalledTimes(1)
    expect(mocks.loadReadingAvailability).toHaveBeenCalledWith(fakeDeps, 'numerology-full', {
      adminPreview: true,
    })
    expect(offer.available).toBe(true)
  })
})
