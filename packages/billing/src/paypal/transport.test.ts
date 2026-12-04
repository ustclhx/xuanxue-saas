import { describe, expect, it } from 'vitest'
import { createPayPalTransport, isPayPalTokenFailure, PayPalHttpError } from './transport.ts'

// 共用请求层只为诊断记下取令牌失败（按异常对象身份）与错误名：原异常对象照样抛出，类型、消息、状态码、
// 错误码都不变；不可扩展、冻结的异常也不被替换。业务分类仍只看原来的 status 与 issue。

function transport(options: { cacheGet?: () => Promise<string | null>; reply?: typeof fetch }) {
  let tokenAttempts = 0
  const fetchImpl: typeof fetch = async (input, init) => {
    if (new URL(String(input)).pathname === '/v1/oauth2/token') tokenAttempts++
    return options.reply ? options.reply(input, init) : Response.json({})
  }
  return {
    transport: createPayPalTransport({
      environment: 'sandbox',
      clientId: 'client',
      clientSecret: 'secret',
      fetch: fetchImpl,
      cache: { get: options.cacheGet ?? (async () => null), put: async () => {} },
    }),
    tokenAttempts: () => tokenAttempts,
  }
}

function cacheError(kind: 'plain' | 'non-extensible' | 'frozen') {
  const error = Object.assign(new Error('cache unavailable'), { code: 'KV_DOWN', status: 503 })
  if (kind === 'non-extensible') Object.preventExtensions(error)
  if (kind === 'frozen') Object.freeze(error)
  return error
}

describe('取访问令牌失败的识别', () => {
  it.each(['plain', 'non-extensible', 'frozen'] as const)(
    '%s 异常：原对象照样抛出，属性不变，识别为取令牌失败；下一次请求再取令牌',
    async (kind) => {
      const error = cacheError(kind)
      let cacheReads = 0
      const { transport: client } = transport({
        cacheGet: async () => {
          cacheReads++
          throw error
        },
      })
      const thrown = await client.request('GET', '/v2/checkout/orders/ABC').catch((e: unknown) => e)
      expect(thrown).toBe(error)
      expect(thrown).toBeInstanceOf(Error)
      expect(thrown).toMatchObject({ message: 'cache unavailable', code: 'KV_DOWN', status: 503 })
      expect(Object.isExtensible(thrown)).toBe(kind === 'plain')
      expect(Object.isFrozen(thrown)).toBe(kind === 'frozen')
      expect(Object.getOwnPropertySymbols(thrown as object)).toEqual([])
      expect(isPayPalTokenFailure(thrown)).toBe(true)
      await client.request('GET', '/v2/checkout/orders/ABC').catch(() => {})
      expect(cacheReads).toBe(2)
    },
  )

  it('令牌接口 401：仍是原来的 PayPalHttpError（状态与消息不变），错误名取标准 error，issue 不变', async () => {
    const { transport: client, tokenAttempts } = transport({
      reply: async () =>
        Response.json(
          { error: 'invalid_client', error_description: 'Client Authentication failed' },
          { status: 401 },
        ),
    })
    const thrown = await client.request('GET', '/v2/checkout/orders/ABC').catch((e: unknown) => e)
    expect(thrown).toBeInstanceOf(PayPalHttpError)
    expect(thrown).toMatchObject({
      status: 401,
      message: 'PayPal HTTP request failed (401)',
      issue: undefined,
      errorName: 'invalid_client',
    })
    expect(JSON.stringify(thrown)).not.toContain('Client Authentication failed')
    expect(isPayPalTokenFailure(thrown)).toBe(true)
    expect(tokenAttempts()).toBe(1)
  })

  it('业务接口错误：issue 仍取第一项明细（拒付分类语义不变），错误名另取顶层 name，不算取令牌失败', async () => {
    const { transport: client } = transport({
      reply: async (input) =>
        new URL(String(input)).pathname === '/v1/oauth2/token'
          ? Response.json({ access_token: 'token', expires_in: 3600 })
          : Response.json(
              {
                name: 'INTERNAL_SERVER_ERROR',
                message: 'An internal server error occurred.',
                details: [{ issue: 'RESOURCE_NOT_FOUND', description: 'x' }],
              },
              { status: 500 },
            ),
    })
    const thrown = await client.request('GET', '/v2/checkout/orders/ABC').catch((e: unknown) => e)
    expect(thrown).toBeInstanceOf(PayPalHttpError)
    expect(thrown).toMatchObject({
      status: 500,
      issue: 'RESOURCE_NOT_FOUND',
      errorName: 'INTERNAL_SERVER_ERROR',
    })
    expect(isPayPalTokenFailure(thrown)).toBe(false)
  })
})
