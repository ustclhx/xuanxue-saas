import { RATE_LIMITED_AUTH_PATHS, TWO_FACTOR_SIGN_IN_PATHS } from '@xuanxue/auth'
import { describe, expect, it, vi } from 'vitest'
import {
  authWorkerBinding,
  forwardToAuthWorker,
  isAuthWorker,
  openForwardedRequest,
  runsNearDatabase,
} from './auth-worker.ts'

const SECRET = 'test-only-'.repeat(4)
const env = {
  BETTER_AUTH_SECRET: SECRET,
  GOOGLE_CLIENT_ID: 'google-id',
  GOOGLE_CLIENT_SECRET: 'google-secret',
  TURNSTILE_SECRET_KEY: 'turnstile-secret',
  PAYPAL_CLIENT_SECRET: 'paypal-secret',
  APP_URL: 'https://arcanumber.com',
} as unknown as Cloudflare.Env
/** 登录 Worker 自己的 env：有绑定与公开变量，没有密钥 */
const authEnv = { AUTH_WORKER: 'true', APP_URL: 'https://arcanumber.com' } as Cloudflare.Env

/** 把一次转发接到 openForwardedRequest，返回登录 Worker 看到的请求 */
async function forward(request: Request, reply: () => Response = () => new Response('ok')) {
  const seen: {
    checked?: string
    wire?: Request
    opened?: Awaited<ReturnType<typeof openForwardedRequest>>
  } = {}
  const response = await forwardToAuthWorker(
    {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        seen.wire = new Request(input as string, init)
        seen.opened = await openForwardedRequest(seen.wire.clone() as Request, authEnv)
        return reply()
      },
    } as unknown as Fetcher,
    request,
    env,
    'request-id-from-web',
    async (copy) => {
      seen.checked = await copy.text()
      return null
    },
  )
  if (!seen.wire || !seen.opened) throw new Error('登录 Worker 没有收到合规的内部请求')
  return { response, checked: seen.checked, wire: seen.wire, opened: seen.opened }
}

describe('转到登录 Worker 的接口', () => {
  const at = (path: string) => runsNearDatabase(new Request(`https://arcanumber.com${path}?code=x`))
  it.each([
    // 扣防刷额度的接口要串行查库，除两步验证第二步外都转过去
    ...[...RATE_LIMITED_AUTH_PATHS]
      .filter((path) => !TWO_FACTOR_SIGN_IN_PATHS.some((item) => item === path))
      .map((path) => `/api/auth${path}`),
    '/api/auth/sign-in/social',
    '/api/auth/callback/google',
    '/api/auth/ok',
  ])('转 %s', (path) => expect(at(path)).toBe(true))
  // 两步验证第二步、不扣额度的接口与后台接口留在原地
  it.each([
    ...TWO_FACTOR_SIGN_IN_PATHS.map((path) => `/api/auth${path}`),
    '/api/auth/get-session',
    '/api/auth/sign-out',
    '/api/auth/update-user',
    '/api/auth/organization/set-active',
    '/api/auth/verify-email',
    '/api/auth/two-factor/enable',
    '/api/auth/reset-password/token-in-link',
    '/api/auth/admin/list-users',
    '/api/auth/sign-in/',
    '/api/authx/sign-in/email',
    '/login',
    '/zh-hans/api/auth/sign-in/email',
  ])('不转 %s', (path) => expect(at(path)).toBe(false))
})

describe('转发保真', () => {
  it('地址、Host、Cookie、访客 IP、国家、正文与请求 ID 原样送达', async () => {
    const body = '{"email":"a@example.com","name":"第一行\\n第二行 é"}'
    const headers = {
      host: 'ganjiday.com',
      cookie: 'a=1; b="x y"; __Secure-better-auth.state=abc%3D',
      'cf-connecting-ip': '203.0.113.7',
      'cf-ipcountry': 'JP',
      'cf-ray': 'ray-NRT',
      'user-agent': 'UA/1.0',
      'content-type': 'application/json',
      'x-turnstile-token': 'token',
    }
    const url = 'https://ganjiday.com/api/auth/sign-in/email?x=%E4%B8%AD&y=1'
    const { checked, opened } = await forward(new Request(url, { method: 'POST', headers, body }))
    expect(opened.request.url).toBe(url)
    expect(opened.request.method).toBe('POST')
    for (const [name, value] of Object.entries(headers))
      expect(opened.request.headers.get(name), name).toBe(value)
    expect(await opened.request.text()).toBe(body)
    // 正文只读一次，检查看到的与转发的相同
    expect(checked).toBe(body)
    expect(opened.checked).toBe(true)
    expect(opened.requestId).toBe('request-id-from-web')
  })

  it('只带登录要用的密钥，密钥与 Cookie 只在正文里，不出现在内部请求的地址和请求头', async () => {
    const { opened, wire } = await forward(
      new Request('https://arcanumber.com/api/auth/callback/google?code=one-time', {
        headers: { cookie: 'session=private' },
      }),
    )
    expect(opened.env.BETTER_AUTH_SECRET).toBe(SECRET)
    expect(opened.env.GOOGLE_CLIENT_SECRET).toBe('google-secret')
    expect(opened.env.PAYPAL_CLIENT_SECRET).toBeUndefined()
    const visible = `${wire.url}\n${JSON.stringify([...wire.headers])}`
    for (const hidden of [SECRET, 'google-secret', 'private', 'one-time'])
      expect(visible).not.toContain(hidden)
    // 回调的 302 必须交给浏览器，不能在内部请求里跟随
    expect(wire.redirect).toBe('manual')
  })

  it('302、多个 Set-Cookie 原样返回；执行机房写进 Server-Timing', async () => {
    const reply = new Headers({ location: 'https://arcanumber.com/', 'cf-placement': 'remote-IAD' })
    reply.append('set-cookie', 'a=1; Path=/; HttpOnly')
    reply.append('set-cookie', 'b=2; Path=/; Expires=Thu, 24 Dec 2026 00:00:00 GMT')
    const { response } = await forward(
      new Request('https://arcanumber.com/api/auth/callback/google'),
      () => new Response(null, { status: 302, headers: reply }),
    )
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('https://arcanumber.com/')
    expect(response.headers.getSetCookie()).toEqual([
      'a=1; Path=/; HttpOnly',
      'b=2; Path=/; Expires=Thu, 24 Dec 2026 00:00:00 GMT',
    ])
    expect(response.headers.get('server-timing')).toMatch(/^auth;dur=\d+;desc="remote-IAD"$/)
    expect(response.headers.has('cf-placement')).toBe(false)
  })

  it('登录 Worker 调用失败时抛出，不重做一次性的登录请求', async () => {
    let calls = 0
    const worker = {
      fetch: async () => {
        calls += 1
        throw new Error('worker unavailable')
      },
    } as unknown as Fetcher
    const request = new Request('https://arcanumber.com/api/auth/callback/google?code=x')
    const pass = async () => null
    await expect(forwardToAuthWorker(worker, request, env, 'id', pass)).rejects.toThrow(
      'unavailable',
    )
    expect(calls).toBe(1)
  })

  it('检查没通过或出错时不调用登录 Worker', async () => {
    const worker = { fetch: vi.fn() } as unknown as Fetcher
    const request = () => new Request('https://arcanumber.com/api/auth/callback/google?code=x')
    const blocked = new Response(null, { status: 429 })
    expect(await forwardToAuthWorker(worker, request(), env, 'id', async () => blocked)).toBe(
      blocked,
    )
    await expect(
      forwardToAuthWorker(worker, request(), env, 'id', async () => {
        throw new Error('check failed')
      }),
    ).rejects.toThrow('check failed')
    expect(worker.fetch).not.toHaveBeenCalled()
  })
})

describe('登录 Worker 只认 web 转来的请求', () => {
  const meta = (change: object) => ({
    v: 1,
    requestId: 'forged',
    url: 'https://arcanumber.com/api/auth/sign-in/email',
    method: 'POST',
    headers: [['cf-connecting-ip', '1.2.3.4']],
    secrets: { BETTER_AUTH_SECRET: SECRET },
    ...change,
  })
  const post = (body: string) =>
    openForwardedRequest(new Request('https://x.test/', { method: 'POST', body }), authEnv)
  it.each([
    ['普通访问', () => openForwardedRequest(new Request('https://x.test/api/auth/ok'), authEnv)],
    ['没有分隔行', () => post('{}')],
    ['不是 JSON', () => post('nope\n')],
    ['JSON null', () => post('null\n')],
    ['版本不认识', () => post(`${JSON.stringify(meta({ v: 2 }))}\n`)],
    ['没有密钥', () => post(`${JSON.stringify(meta({ secrets: {} }))}\n`)],
    [
      '不是登录接口',
      () => post(`${JSON.stringify(meta({ url: 'https://arcanumber.com/api/auth/admin/x' }))}\n`),
    ],
  ])('%s 被拒绝', async (_name, open) => expect(await open()).toBeNull())

  it.each(TWO_FACTOR_SIGN_IN_PATHS)('旧版 web 转来的 %s 仍然接受', async (path) => {
    const url = `https://arcanumber.com/api/auth${path}`
    expect((await post(`${JSON.stringify(meta({ url }))}\n`))?.request.url).toBe(url)
  })

  it.each([
    ['没有标记（旧版 web）', {}, false],
    ['标记不是 true', { checked: 'true' }, false],
    ['只写在请求头里', { headers: [['checked', 'true']] }, false],
    ['标记为 true', { checked: true }, true],
  ])('已检查标记：%s', async (_name, change, checked) => {
    expect((await post(`${JSON.stringify(meta(change))}\n`))?.checked).toBe(checked)
  })
})

it('绑定缺失时不转发；公开的 web 不会把自己当成登录 Worker', () => {
  expect(authWorkerBinding({} as Cloudflare.Env)).toBeUndefined()
  expect(isAuthWorker(env)).toBe(false)
  expect(isAuthWorker(authEnv)).toBe(true)
})
