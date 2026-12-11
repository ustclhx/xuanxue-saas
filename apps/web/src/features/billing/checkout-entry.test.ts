// 结账与回跳确认入口：未启用的付款方式在会话与空间查询之前被拒（审查 #384 第 1 轮）。
// 用最小的中间件调用链按声明顺序执行真实的中间件列表，会话与空间中间件替换为只计数的探针，
// 从而在入口层面验证「关闭时零查询、开启时照常进入」，两种状态各用显式配置。
import { beforeEach, expect, it, vi } from 'vitest'

type Next = (ctx?: Record<string, unknown>) => Promise<Record<string, unknown>>
type ServerFn = (ctx: Record<string, unknown> & { next: Next }) => unknown
interface Middleware {
  options: { middleware?: Middleware[]; server?: ServerFn }
}

const mocks = vi.hoisted(() => ({
  providers: ['stripe'] as string[],
  sessionReads: 0,
  workspaceReads: 0,
  checkout: vi.fn(async () => ({ url: 'https://checkout.test/session' })),
  confirm: vi.fn(async () => undefined),
}))

vi.mock('@tanstack/react-start', () => {
  const middleware = (options: Middleware['options'] = {}) => ({
    options,
    middleware: (list: Middleware[]) => middleware({ ...options, middleware: list }),
    validator: () => middleware(options),
    inputValidator: () => middleware(options),
    server: (server: ServerFn) => middleware({ ...options, server }),
  })
  const flatten = (list: Middleware[]): Middleware[] =>
    list.flatMap((item) => [...flatten(item.options.middleware ?? []), item])
  const serverFn = (list: Middleware[] = []) => ({
    middleware: (more: Middleware[]) => serverFn([...list, ...more]),
    inputValidator: () => serverFn(list),
    validator: () => serverFn(list),
    handler:
      (handler: (ctx: Record<string, unknown>) => unknown) => async (input: { data: unknown }) => {
        const chain = flatten(list)
        const run = async (index: number, ctx: Record<string, unknown>) => {
          const item = chain[index]
          if (!item) return { ...ctx, result: await handler(ctx) }
          if (!item.options.server) return run(index + 1, ctx)
          const next: Next = (extra = {}) =>
            run(index + 1, {
              ...ctx,
              ...extra,
              context: { ...(ctx.context as object), ...(extra.context as object) },
            })
          return (await item.options.server({ ...ctx, next })) as Record<string, unknown>
        }
        return (await run(0, { data: input.data, context: {} })).result
      },
  })
  return { createMiddleware: () => middleware(), createServerFn: () => serverFn() }
})
vi.mock('@tanstack/react-start/server', () => ({
  setResponseStatus: vi.fn(),
  getRequest: () => new Request('https://ganjiday.com/app/personal/billing'),
}))
vi.mock('../../server/middleware.ts', async () => {
  const { createMiddleware } = await import('@tanstack/react-start')
  return {
    withAccountUser: createMiddleware({ type: 'function' }).server(({ next }) => next()),
    withRealSession: createMiddleware({ type: 'function' }).server(({ next }) => {
      mocks.sessionReads++
      return next()
    }),
    withWorkspace: createMiddleware({ type: 'function' }).server(({ next }) => {
      mocks.workspaceReads++
      return next({
        context: {
          db: {},
          user: { id: 'user' },
          workspace: { id: 'ws', slug: 'personal' },
          workspaceReadOnly: false,
        },
      })
    }),
  }
})
vi.mock('../../server/runtime.ts', () => ({
  getWebRuntime: () => ({
    config: { APP_URL: 'https://arcanumber.com' },
    cache: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
    requestMeta: { clientIp: '198.51.100.1' },
  }),
}))
vi.mock('../../server/template-config.ts', async (original) => {
  const { templateConfig } = await original<typeof import('../../server/template-config.ts')>()
  return {
    templateConfig: {
      ...templateConfig,
      billing: {
        ...templateConfig.billing,
        get providers() {
          return mocks.providers
        },
      },
    },
  }
})
vi.mock('@xuanxue/billing', async (original) => ({
  ...(await original<typeof import('@xuanxue/billing')>()),
  createPaymentRuntime: () => ({ providers: {}, readiness: [] }),
  createCheckout: mocks.checkout,
  confirmCheckout: mocks.confirm,
}))

import { checkoutCustomer, confirmCustomerCheckout } from './customer.functions.ts'

const call = (fn: unknown, data: Record<string, unknown>) =>
  (fn as (input: { data: unknown }) => Promise<unknown>)({ data })
const checkout = (provider: string) =>
  call(checkoutCustomer, {
    slug: 'personal',
    provider,
    planPriceId: '0193e6a0-0000-7000-8000-000000000001',
    idempotencyKey: '0193e6a0-0000-7000-8000-000000000002',
  })
const confirm = (provider: string) =>
  call(confirmCustomerCheckout, { slug: 'personal', provider, providerRef: 'ORDER-TOKEN' })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.sessionReads = 0
  mocks.workspaceReads = 0
})

it('PayPal off: checkout and return confirmation are rejected before any session or workspace read', async () => {
  mocks.providers = ['stripe']
  expect(await checkout('paypal')).toEqual({ ok: false, error: 'BILLING_PROVIDER_DISABLED' })
  expect(await confirm('paypal')).toEqual({ ok: false, error: 'BILLING_PROVIDER_DISABLED' })
  expect(mocks.sessionReads).toBe(0)
  expect(mocks.workspaceReads).toBe(0)
  expect(mocks.checkout).not.toHaveBeenCalled()
  expect(mocks.confirm).not.toHaveBeenCalled()
})

it('PayPal off: Stripe checkout still goes through the session and workspace checks', async () => {
  mocks.providers = ['stripe']
  expect(await checkout('stripe')).toEqual({
    ok: true,
    result: { url: 'https://checkout.test/session' },
  })
  expect(mocks.workspaceReads).toBe(1)
  expect(mocks.sessionReads).toBe(1)
})

it('PayPal back on (config only): PayPal checkout and confirmation reach the service again', async () => {
  mocks.providers = ['stripe', 'paypal']
  expect(await checkout('paypal')).toMatchObject({ ok: true })
  expect(await confirm('paypal')).toEqual({ ok: true, result: { status: 'awaiting_payment' } })
  expect(mocks.checkout).toHaveBeenCalledWith(
    expect.objectContaining({ enabledProviders: ['stripe', 'paypal'] }),
    expect.objectContaining({ provider: 'paypal' }),
  )
  expect(mocks.workspaceReads).toBe(2)
})
