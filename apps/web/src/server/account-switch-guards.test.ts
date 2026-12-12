import { ACCOUNT_SWITCHED, ACCOUNT_USER_HEADER } from '@xuanxue/auth/account-user'
import { AppError } from '@xuanxue/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// 覆盖事项 255 全部 4 个 HTTP 扣积分/停止端点与 15 个 Server Function 的换号硬拦截：
// - HTTP 端点在 requireFreshSession 后即刻拒绝不匹配的 x-xuanxue-account-user，返回 409 ACCOUNT_SWITCHED；
// - 13 个空间写 Server Function 均把 withAccountUser 放在 withWorkspace 之前，且校验器同时兼容带与不带 accountUserId；
// - checkReadingOffer 挂 withAccountUser，换号时直接 409 不替新号领每日积分；
// - createChatContextLink 按换号 / 过期 / 封禁 / 真访客准确分流。

const mocks = vi.hoisted(() => {
  const setStatus = vi.fn()
  const freshSession = vi.fn()
  const readSession = vi.fn()
  const checkDaily = vi.fn()
  const loadOffer = vi.fn()
  const withAccountUser = { __tag: 'withAccountUser' }
  const withWorkspace = { __tag: 'withWorkspace' }
  const withRealSession = { __tag: 'withRealSession' }
  const withSession = { __tag: 'withSession' }
  return {
    setStatus,
    freshSession,
    readSession,
    checkDaily,
    loadOffer,
    withAccountUser,
    withWorkspace,
    withRealSession,
    withSession,
  }
})

type RecordedFn = {
  middleware: unknown[]
  validator?: { parse: (v: unknown) => unknown }
  handler?: (ctx: { data: unknown; context: unknown }) => Promise<unknown>
}

vi.mock('@tanstack/react-start', () => ({
  createMiddleware: () => {
    const chain = {
      middleware: () => chain,
      validator: () => chain,
      server: (fn: unknown) => ({ options: { server: fn } }),
    }
    return chain
  },
  createServerFn: () => {
    const recorded: RecordedFn = { middleware: [] }
    const builder = {
      middleware: (list: unknown[]) => {
        recorded.middleware.push(...list)
        return builder
      },
      validator: (schema: { parse: (v: unknown) => unknown }) => {
        recorded.validator = schema
        return builder
      },
      inputValidator: (schema: { parse: (v: unknown) => unknown }) => {
        recorded.validator = schema
        return builder
      },
      handler: (fn: (ctx: { data: unknown; context: unknown }) => Promise<unknown>) => {
        recorded.handler = fn
        return Object.assign(() => undefined, { recorded })
      },
    }
    return builder
  },
}))

vi.mock('@tanstack/react-start/server', () => ({
  getRequest: () => new Request('https://arcanumber.com/numerology-calculator'),
  setResponseStatus: mocks.setStatus,
}))

vi.mock('@xuanxue/auth', async (original) => ({
  ...(await original<typeof import('@xuanxue/auth')>()),
  requireFreshSession: mocks.freshSession,
}))

vi.mock('./middleware.ts', () => ({
  withAccountUser: mocks.withAccountUser,
  withWorkspace: mocks.withWorkspace,
  withRealSession: mocks.withRealSession,
  withSession: mocks.withSession,
}))

vi.mock('./runtime.ts', () => ({
  getWebRuntime: () => ({
    db: {},
    auth: { site: 'west' },
    site: 'west',
    cache: {},
    config: { BETTER_AUTH_SECRET: 'test-secret-0123456789abcdef0123456789' },
  }),
}))

vi.mock('../features/i18n/session.server.ts', () => ({
  readRequestSession: mocks.readSession,
}))

vi.mock('../features/credits/daily.server.ts', () => ({
  checkDailyCredits: mocks.checkDaily,
}))

vi.mock('../features/readings/offer.server.ts', () => ({
  loadReadingOffer: mocks.loadOffer,
  UNAVAILABLE_OFFER: { available: false },
}))

const { handleReadingRequest } = await import('../features/readings/generate.ts')
const { handleChatRequest, handleChatStopRequest, handleChatRequestStopRequest } = await import(
  '../features/ai/chat.ts'
)
const { checkoutCustomer, manageCustomerSubscription, confirmCustomerCheckout } = await import(
  '../features/billing/customer.functions.ts'
)
const { requestCustomerRefund } = await import('../features/billing/refund.functions.ts')
const { deleteReading, getReadingOffer } = await import(
  '../features/readings/readings.functions.ts'
)
const { checkGuestUnlock, checkReadingOffer } = await import(
  '../features/readings/unlock-check.functions.ts'
)
const { createConversation, renameConversation, setConversationArchived } = await import(
  '../features/ai/conversations.functions.ts'
)
const {
  startSubjectConversation,
  startTemporarySubjectConversation,
  setMessageFeedback,
  getFollowUps,
} = await import('../features/ai/subject-chat.functions.ts')
const { createDailyChatLink } = await import('../features/daily/today.functions.ts')
const { createChatContextLink } = await import('../features/ai/chat-context.functions.ts')

const UUID = '01900000-0000-7000-8000-000000000001'

function rec(fn: unknown): RecordedFn {
  return (fn as { recorded: RecordedFn }).recorded
}

beforeEach(() => {
  mocks.setStatus.mockReset()
  mocks.freshSession.mockReset()
  mocks.readSession.mockReset()
  mocks.checkDaily.mockReset()
  mocks.loadOffer.mockReset()
})

describe('HTTP 扣积分与停止端点换号硬拦截', () => {
  const sessionB = {
    user: { id: 'user-b', role: 'user', email: 'b@example.com', emailVerified: true, site: 'west' },
    session: { id: 'sess-b', activeOrganizationId: null },
  }
  const untouchedDb = new Proxy(
    {},
    {
      get() {
        throw new Error('数据库不应在换号拒绝前被调用')
      },
    },
  )

  it('POST /api/readings 携带不匹配 x-xuanxue-account-user 返回 409 ACCOUNT_SWITCHED 且不触碰 DB', async () => {
    mocks.freshSession.mockResolvedValueOnce(sessionB)
    const request = new Request('https://arcanumber.com/api/readings', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [ACCOUNT_USER_HEADER]: 'user-a',
      },
      body: JSON.stringify({ kind: 'numerology-full', input: {}, locale: 'en', site: 'west' }),
    })
    const response = await handleReadingRequest(request, {
      db: untouchedDb,
      auth: { site: 'west' },
    } as never)
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: ACCOUNT_SWITCHED } })
  })

  it('POST /api/ai/chat、/stop、/$messageId/stop 携带不匹配头均返回 409 ACCOUNT_SWITCHED', async () => {
    const deps = { db: untouchedDb, auth: { site: 'west' } } as never
    const headers = {
      'content-type': 'application/json',
      [ACCOUNT_USER_HEADER]: 'user-a',
    }

    mocks.freshSession.mockResolvedValueOnce(sessionB)
    const chatRes = await handleChatRequest(
      new Request('https://arcanumber.com/api/ai/chat', { method: 'POST', headers, body: '{}' }),
      deps,
    )
    expect(chatRes.status).toBe(409)
    expect(await chatRes.json()).toMatchObject({ error: { code: ACCOUNT_SWITCHED } })

    mocks.freshSession.mockResolvedValueOnce(sessionB)
    const stopMsgRes = await handleChatStopRequest(
      new Request(`https://arcanumber.com/api/ai/chat/${UUID}/stop`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ slug: 'u-a' }),
      }),
      UUID,
      deps,
    )
    expect(stopMsgRes.status).toBe(409)
    expect(await stopMsgRes.json()).toMatchObject({ error: { code: ACCOUNT_SWITCHED } })

    mocks.freshSession.mockResolvedValueOnce(sessionB)
    const stopReqRes = await handleChatRequestStopRequest(
      new Request('https://arcanumber.com/api/ai/chat/stop', {
        method: 'POST',
        headers,
        body: JSON.stringify({ slug: 'u-a', conversationId: UUID, requestId: UUID }),
      }),
      deps,
    )
    expect(stopReqRes.status).toBe(409)
    expect(await stopReqRes.json()).toMatchObject({ error: { code: ACCOUNT_SWITCHED } })
  })
})

describe('13 个空间写 Server Function 与 checkReadingOffer 均接 withAccountUser', () => {
  const workspaceMutations: readonly [string, unknown, Record<string, unknown>][] = [
    [
      'checkoutCustomer',
      checkoutCustomer,
      { slug: 'u-a', provider: 'stripe', planPriceId: UUID, idempotencyKey: UUID },
    ],
    [
      'manageCustomerSubscription',
      manageCustomerSubscription,
      { slug: 'u-a', subscriptionId: UUID, action: 'cancel' },
    ],
    [
      'confirmCustomerCheckout',
      confirmCustomerCheckout,
      { slug: 'u-a', provider: 'paypal', providerRef: 'ref-1' },
    ],
    [
      'requestCustomerRefund',
      requestCustomerRefund,
      { slug: 'u-a', paymentId: UUID, reason: 'duplicate', contactEmail: 'u@example.com' },
    ],
    ['deleteReading', deleteReading, { slug: 'u-a', id: UUID }],
    ['createConversation', createConversation, { slug: 'u-a' }],
    ['renameConversation', renameConversation, { slug: 'u-a', conversationId: UUID, title: 'T' }],
    [
      'setConversationArchived',
      setConversationArchived,
      { slug: 'u-a', conversationId: UUID, archived: true },
    ],
    [
      'startSubjectConversation',
      startSubjectConversation,
      { slug: 'u-a', subject: { type: 'reading', id: UUID } },
    ],
    [
      'startTemporarySubjectConversation',
      startTemporarySubjectConversation,
      { slug: 'u-a', token: 'tok' },
    ],
    ['setMessageFeedback', setMessageFeedback, { slug: 'u-a', messageId: UUID, rating: 'up' }],
    ['getFollowUps', getFollowUps, { slug: 'u-a', messageId: UUID }],
    ['createDailyChatLink', createDailyChatLink, { slug: 'u-a', date: '2026-12-12' }],
  ]

  it.each(workspaceMutations)(
    '%s 将 withAccountUser 置于 withWorkspace 之前，且兼容带与不带 accountUserId',
    (_name, fn, baseInput) => {
      const { middleware, validator } = rec(fn)
      const accountIdx = middleware.indexOf(mocks.withAccountUser)
      const workspaceIdx = middleware.indexOf(mocks.withWorkspace)
      expect(accountIdx).toBeGreaterThanOrEqual(0)
      expect(workspaceIdx).toBeGreaterThan(accountIdx)
      expect(validator).toBeDefined()
      // 不带 accountUserId 向后兼容
      expect(() => validator?.parse(baseInput)).not.toThrow()
      // 带 accountUserId（含 strictObject）校验通过
      expect(() => validator?.parse({ ...baseInput, accountUserId: 'user-a' })).not.toThrow()
    },
  )

  it('checkReadingOffer 挂 withAccountUser 且必须传 accountUserId，透传已校验会话给 loadReadingOffer', async () => {
    const { middleware, validator, handler } = rec(checkReadingOffer)
    expect(middleware).toEqual([mocks.withAccountUser])
    expect(() =>
      validator?.parse({ kind: 'numerology-full', locale: 'en', accountUserId: 'user-a' }),
    ).not.toThrow()
    expect(() => validator?.parse({ kind: 'numerology-full', locale: 'en' })).toThrow()

    mocks.loadOffer.mockResolvedValueOnce({ available: true, viewer: { userId: 'user-a' } })
    const res = await handler?.({
      data: { kind: 'numerology-full', locale: 'en', accountUserId: 'user-a' },
      context: { user: { id: 'user-a', role: 'user' }, session: { id: 's-1' } },
    })
    expect(res).toMatchObject({ available: true, viewer: { userId: 'user-a' } })
    expect(mocks.loadOffer).toHaveBeenCalledWith(
      { kind: 'numerology-full', locale: 'en', accountUserId: 'user-a' },
      {
        session: { user: { id: 'user-a', role: 'user' }, session: { id: 's-1' } },
        adminPreview: false,
      },
    )
    expect(mocks.checkDaily).not.toHaveBeenCalled()
  })

  it('checkGuestUnlock 在查余额与领每日积分之前核对访客会话：未登录返回 guest、已登录设 409、封禁设 403', async () => {
    const { handler } = rec(checkGuestUnlock)

    mocks.readSession.mockRejectedValueOnce(
      new AppError('SESSION_REQUIRED', 'session required', { status: 401 }),
    )
    expect(await handler?.({ data: undefined, context: {} })).toEqual({ status: 'guest' })
    expect(mocks.setStatus).not.toHaveBeenCalled()

    mocks.readSession.mockResolvedValueOnce({ user: { id: 'user-b' } })
    expect(await handler?.({ data: undefined, context: {} })).toEqual({
      status: 'account_switched',
    })
    expect(mocks.setStatus).toHaveBeenCalledWith(409)

    mocks.setStatus.mockReset()
    mocks.readSession.mockRejectedValueOnce(
      new AppError('USER_BANNED', 'account suspended', { status: 403 }),
    )
    expect(await handler?.({ data: undefined, context: {} })).toEqual({ status: 'banned' })
    expect(mocks.setStatus).toHaveBeenCalledWith(403)
    expect(mocks.loadOffer).not.toHaveBeenCalled()
    expect(mocks.checkDaily).not.toHaveBeenCalled()
  })

  it('getReadingOffer 带 guest: true 时以 session: null 读取公开报价，不触碰会话与每日积分', async () => {
    mocks.loadOffer.mockResolvedValueOnce({ available: true, viewer: null })
    await rec(getReadingOffer).handler?.({
      data: { kind: 'numerology-full', locale: 'en', guest: true },
      context: {},
    })
    expect(mocks.loadOffer).toHaveBeenCalledWith(
      { kind: 'numerology-full', locale: 'en', guest: true },
      { session: null, adminPreview: false },
    )
    expect(mocks.checkDaily).not.toHaveBeenCalled()
  })
})

describe('createChatContextLink 换号、过期、封禁与真访客分流', () => {
  const baseData = {
    kind: 'numerology-full',
    locale: 'en',
    input: { birthDate: '1987-11-29' },
    returnTo: '/life-path-number',
  }

  it('已登录页换号时设置 409 并返回 account_switched', async () => {
    mocks.readSession.mockResolvedValueOnce({ user: { id: 'user-b' } })
    const result = await rec(createChatContextLink).handler?.({
      data: { ...baseData, accountUserId: 'user-a' },
      context: {},
    })
    expect(result).toEqual({ status: 'account_switched' })
    expect(mocks.setStatus).toHaveBeenCalledWith(409)
  })

  it('已登录页会话失效返回 401 session_required，封禁返回 403 banned', async () => {
    mocks.readSession.mockRejectedValueOnce(
      new AppError('SESSION_REQUIRED', 'session required', { status: 401 }),
    )
    const expired = await rec(createChatContextLink).handler?.({
      data: { ...baseData, accountUserId: 'user-a' },
      context: {},
    })
    expect(expired).toEqual({ status: 'session_required' })
    expect(mocks.setStatus).toHaveBeenCalledWith(401)

    mocks.setStatus.mockReset()
    mocks.readSession.mockRejectedValueOnce(
      new AppError('USER_BANNED', 'account suspended', { status: 403 }),
    )
    const banned = await rec(createChatContextLink).handler?.({
      data: { ...baseData, accountUserId: 'user-a' },
      context: {},
    })
    expect(banned).toEqual({ status: 'banned' })
    expect(mocks.setStatus).toHaveBeenCalledWith(403)
  })

  it('真访客未传 accountUserId：401 保持 login，403 返回 banned', async () => {
    mocks.readSession.mockRejectedValueOnce(
      new AppError('SESSION_REQUIRED', 'session required', { status: 401 }),
    )
    const login = await rec(createChatContextLink).handler?.({ data: baseData, context: {} })
    expect(login).toEqual({ status: 'login' })

    mocks.readSession.mockRejectedValueOnce(
      new AppError('USER_BANNED', 'account suspended', { status: 403 }),
    )
    const banned = await rec(createChatContextLink).handler?.({ data: baseData, context: {} })
    expect(banned).toEqual({ status: 'banned' })
    expect(mocks.setStatus).toHaveBeenCalledWith(403)

    mocks.setStatus.mockReset()
    mocks.readSession.mockResolvedValueOnce({ user: { id: 'user-b' } })
    const guestSwitched = await rec(createChatContextLink).handler?.({
      data: { ...baseData, expectedGuest: true },
      context: {},
    })
    expect(guestSwitched).toEqual({ status: 'account_switched' })
    expect(mocks.setStatus).toHaveBeenCalledWith(409)
  })
})
