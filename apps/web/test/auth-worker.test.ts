import { env as bindings } from 'cloudflare:workers'
import {
  ACCOUNT_USER_HEADER,
  AUTH_TURNSTILE_ACTIONS,
  PROTECTED_AUTH_PATHS,
  RATE_LIMIT_ONLY_AUTH_PATHS,
} from '@xuanxue/auth'
import { grantSignupBonus } from '@xuanxue/billing'
import { createDb } from '@xuanxue/db'
import { newId } from '@xuanxue/shared'
import { captureFirstTouch, encodeFirstTouch } from '@xuanxue/shared/analytics'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// 登录 Worker（openspec move-sign-in-near-database）：同一份入口代码按两份 env 各当一个 Worker，中间只有服务绑定，
// 核对注册与登录在「转到登录 Worker」和「就地执行」两种部署下结果相同。Google 与 Turnstile 由 fetch 替身返回，不访问外部服务。
vi.mock('@tanstack/react-start/server', () => ({
  createStartHandler: () => async (request: Request) => {
    const { getWebRuntime } = await import('../src/server/runtime.ts')
    return getWebRuntime().handleAuthRequest(request)
  },
  defaultStreamHandler: () => {},
}))

import { templateConfig } from '../src/server/template-config.ts'
import worker from '../src/server.ts'

const DOMAIN = `${newId()}.auth-worker.example.com`
const ORIGIN = 'https://ganjiday.com'
const VISITOR_IP = '203.0.113.7'
const SECRETS = {
  BETTER_AUTH_SECRET: 'test-only-'.repeat(4),
  GOOGLE_CLIENT_ID: 'google-id',
  GOOGLE_CLIENT_SECRET: 'google-secret',
  TURNSTILE_SECRET_KEY: 'turnstile-secret',
}
/** 每个请求各开连接且不关闭（线上由 Hyperdrive 复用）；这里直连测试库，空闲 1 秒就断开，免得用满连接数 */
const HYPERDRIVE = (() => {
  const url = new URL(bindings.HYPERDRIVE.connectionString)
  url.searchParams.set('idle_timeout', '1')
  return { connectionString: url.href }
})()
const db = createDb(HYPERDRIVE)
const sql = db.$client
/** 两边各自登记到 waitUntil 的任务：访客断开后平台只保证这些做完 */
const pending = { web: [] as Promise<unknown>[], authWorker: [] as Promise<unknown>[] }
const context = (tasks: Promise<unknown>[]) =>
  ({
    waitUntil: (task: Promise<unknown>) => void tasks.push(task),
    passThroughOnException() {},
    props: {},
  }) as unknown as ExecutionContext
/** 等登记的任务做完；做的过程中可能又登记新的 */
async function background(tasks = [...pending.web, ...pending.authWorker]) {
  await Promise.all(tasks)
}

/** 两份 env 共用的资源，记录限流键与统计消息 */
function deployment(forwarded: boolean, { limit = Number.POSITIVE_INFINITY } = {}) {
  const kv = new Map<string, string>()
  // 限流绑定按运行实例计数，两边互不相通：各用一份计数
  const counted = { web: [] as string[], authWorker: [] as string[] }
  const mails: { props?: { otp?: string } }[] = []
  const events: { analytics?: Record<string, unknown> }[] = []
  const rate = (keys: string[]) => ({
    limit: async ({ key }: { key: string }) => {
      keys.push(key)
      return { success: keys.filter((used) => used === key).length <= limit }
    },
  })
  const shared = {
    APP_URL: 'https://arcanumber.com',
    TURNSTILE_SITE_KEY: 'site-key',
    HYPERDRIVE,
    HYPERDRIVE_CACHED: HYPERDRIVE,
    FILES: bindings.FILES,
    CACHE: {
      get: async (key: string) => kv.get(key) ?? null,
      put: async (key: string, value: string) => void kv.set(key, value),
      delete: async (key: string) => void kv.delete(key),
    },
    RL_AI: rate([]),
    RL_API: rate([]),
    RL_ADMIN_MCP: rate([]),
    EMAIL_QUEUE: { send: async (message: (typeof mails)[number]) => void mails.push(message) },
    EVENTS_QUEUE: { send: async (message: (typeof events)[number]) => void events.push(message) },
  }
  let forwards = 0
  const call = (request: Request, env: object, tasks = pending.web) =>
    worker.fetch(
      request as unknown as Parameters<typeof worker.fetch>[0],
      env as Cloudflare.Env,
      context(tasks),
    )
  // 登录 Worker 的部署里没有任何密钥
  const authWorkerEnv = { ...shared, RL_AUTH: rate(counted.authWorker), AUTH_WORKER: 'true' }
  const web = {
    ...shared,
    RL_AUTH: rate(counted.web),
    ...SECRETS,
    ...(forwarded && {
      AUTH_NEAR_DB: {
        fetch: (input: RequestInfo, init?: RequestInit) => {
          forwards += 1
          return call(new Request(input, init), authWorkerEnv, pending.authWorker)
        },
      },
    }),
  }
  return {
    counted,
    events,
    mails,
    forwards: () => forwards,
    authWorkerEnv,
    call,
    web: (path: string, init: RequestInit = {}, origin = ORIGIN) =>
      call(
        new Request(`${origin}${path}`, {
          ...init,
          headers: {
            host: new URL(origin).host,
            origin,
            'cf-connecting-ip': VISITOR_IP,
            'cf-ipcountry': 'JP',
            'user-agent': 'UA/1.0',
            'x-turnstile-token': 'token',
            ...(init.body ? { 'content-type': 'application/json' } : {}),
            ...(init.headers as Record<string, string>),
          },
          redirect: 'manual',
        }),
        web,
      ),
  }
}

const cookies = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ')

const b64url = (value: unknown) =>
  btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

let siteverify: FormData[] = []
function mockProviders(email: string) {
  const original = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.startsWith('https://challenges.cloudflare.com/')) {
      const form = init?.body as FormData
      siteverify.push(form)
      return Response.json({
        success: true,
        action: form.get('response') === 'token' ? action : undefined,
      })
    }
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      // hd 与邮箱域名一致，按已验证的邮箱处理（oauth-email.ts）
      const claims = { sub: `sub-${email}`, email, email_verified: true, name: 'G', hd: DOMAIN }
      return Response.json({
        access_token: 'a',
        id_token: `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url(claims)}.sig`,
        token_type: 'Bearer',
      })
    }
    return original(input, init)
  })
}
let action = ''

async function google(app: ReturnType<typeof deployment>, extraCookie = '') {
  const start = await app.web('/api/auth/sign-in/social', {
    method: 'POST',
    body: JSON.stringify({
      provider: 'google',
      callbackURL: '/zh-hans',
      errorCallbackURL: '/zh-hans/login',
      disableRedirect: true,
    }),
  })
  expect(start.status).toBe(200)
  const { url } = (await start.json()) as { url: string }
  const authorize = new URL(url)
  const callback = await app.web(
    `/api/auth/callback/google?code=one-time&state=${encodeURIComponent(authorize.searchParams.get('state') ?? '')}`,
    { headers: { cookie: [cookies(start), extraCookie].filter(Boolean).join('; ') } },
  )
  return { authorize, callback }
}

beforeAll(() => vi.stubGlobal('__APP_VERSION__', 'test'))
beforeEach(() => {
  siteverify = []
})
afterEach(async () => {
  await background()
  pending.web.length = 0
  pending.authWorker.length = 0
  vi.restoreAllMocks()
})
afterAll(async () => {
  const ids = (await sql`select id from "user" where email like ${`%@${DOMAIN}`}`).map(
    (row) => row.id as string,
  )
  if (ids.length === 0) return
  await sql`delete from session where user_id in ${sql(ids)}`
  await sql`delete from user_attribution where user_id in ${sql(ids)}`
  await sql`delete from credit_daily_claim where user_id in ${sql(ids)}`
  await sql`delete from credit_ledger where workspace_id in ${sql(ids)}`
  await sql`delete from credit_grant where workspace_id in ${sql(ids)}`
  await sql`delete from member where user_id in ${sql(ids)}`
  await sql`delete from organization where id in ${sql(ids)}`
  await sql`delete from two_factor where user_id in ${sql(ids)}`
  await sql`delete from account where user_id in ${sql(ids)}`
  await sql`delete from "user" where id in ${sql(ids)}`
})

describe.each([
  ['转到登录 Worker', true],
  ['就地执行（没有绑定）', false],
])('%s', (_name, forwarded) => {
  it('Google 首次注册：账号、会话、归因、统计、积分与跳转都齐全', async () => {
    const app = deployment(forwarded)
    const email = `google-${forwarded}@${DOMAIN}`
    mockProviders(email)
    const touch = captureFirstTouch({ url: new URL(`${ORIGIN}/zh-hans?utm_source=chatgpt`) })
    const { authorize, callback } = await google(app, `xuanxue_ft=${encodeFirstTouch(touch)}`)
    // 站点取自访客访问的域名
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/auth/callback/google`)
    expect(callback.status).toBe(302)
    expect(callback.headers.get('location')).toMatch(/\/zh-hans$/)
    expect(callback.headers.getSetCookie().join('\n')).toMatch(
      /__Secure-better-auth\.session_token=[^;]+;.*HttpOnly/,
    )
    // 安全头与请求 ID 由 web 加一次
    expect(callback.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/)
    expect(callback.headers.get('x-frame-options')).toBe('DENY')
    expect(callback.headers.has('server-timing')).toBe(forwarded)
    expect(app.forwards()).toBe(forwarded ? 2 : 0)

    const [row] = await sql`
      select u.site, u.id, s.ip_address, s.user_agent, a.signup_host, a.source,
        (select count(*)::int from credit_grant g where g.workspace_id = u.id) as grants
      from "user" u join session s on s.user_id = u.id
      left join user_attribution a on a.user_id = u.id where u.email = ${email}`
    expect(row).toMatchObject({
      site: 'east',
      ip_address: VISITOR_IP,
      user_agent: 'UA/1.0',
      signup_host: 'ganjiday.com',
      source: 'chatgpt',
      grants: 2,
    })
    expect(app.events.map((event) => event.analytics)).toContainEqual(
      expect.objectContaining({
        event: 'sign_up',
        userId: row?.id,
        clientIp: VISITOR_IP,
        host: 'ganjiday.com',
      }),
    )
  })

  it('邮箱注册：限流与人机验证用真实访客 IP，另一次密码登录成功', async () => {
    const app = deployment(forwarded)
    const email = `password-${forwarded}@${DOMAIN}`
    mockProviders(email)
    action = 'sign-up'
    const body = { email, password: 'correct-horse-battery-staple' }
    const signUp = await app.web('/api/auth/sign-up/email', {
      method: 'POST',
      body: JSON.stringify({ ...body, name: '王' }),
    })
    expect(signUp.status).toBe(200)
    expect(app.counted.web[0]).toBe(`auth:ip:${VISITOR_IP}`)
    expect(siteverify[0]?.get('remoteip')).toBe(VISITOR_IP)
    action = 'sign-in'
    const signIn = await app.web('/api/auth/sign-in/email', {
      method: 'POST',
      body: JSON.stringify(body),
    })
    expect(signIn.status).toBe(200)
    expect(cookies(signIn)).toContain('__Secure-better-auth.session_token=')
    const wrong = await app.web('/api/auth/sign-in/email', {
      method: 'POST',
      body: JSON.stringify({ ...body, password: 'wrong-password' }),
    })
    expect(wrong.status).toBe(401)
    expect(await wrong.json()).toMatchObject({ code: 'INVALID_EMAIL_OR_PASSWORD' })
  })

  it('回调找不到授权状态时回到本站登录页', async () => {
    const app = deployment(forwarded)
    const response = await app.web('/api/auth/callback/google?code=x&state=unknown')
    expect(response.status).toBe(302)
    expect(new URL(response.headers.get('location') ?? '', ORIGIN).host).toBe('ganjiday.com')
  })
})

describe('防刷额度只在 web 扣一次', () => {
  // 关闭的登录方式没有接口（404），不会计数
  const closed = [
    '/sign-in/magic-link',
    '/two-factor/verify-totp',
    '/two-factor/verify-backup-code',
  ]
  const paths = [...new Set([...PROTECTED_AUTH_PATHS, ...RATE_LIMIT_ONLY_AUTH_PATHS])].filter(
    (path) => !closed.includes(path),
  )
  const LIMIT = paths.length - 1
  const send = (app: ReturnType<typeof deployment>, path: string, email: string, ip: string) =>
    app.web(`/api/auth${path}`, {
      method: 'POST',
      headers: { 'cf-connecting-ip': ip },
      // 每个接口都带齐各自的必填项：缺项也会先计数，但这里要走到按邮箱计数那一步
      body: JSON.stringify({
        email,
        name: 'n',
        type: 'sign-in',
        otp: '000000',
        password: 'wrong-password-1',
        newPassword: 'wrong-password-1',
        token: 'no-such-token',
      }),
    })
  /** 人机验证按各接口的动作名放行 */
  const passTurnstile = () =>
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      // 不同接口的动作名不同，由 current 指定
      Response.json({ success: true, action: AUTH_TURNSTILE_ACTIONS[current] }),
    )
  let current: keyof typeof AUTH_TURNSTILE_ACTIONS = '/sign-in/email'

  it('同一 IP 在这组接口间切换，合计到限额就拒绝，登录 Worker 不计数', async () => {
    const app = deployment(true, { limit: LIMIT })
    passTurnstile()
    const statuses: number[] = []
    for (const [index, path] of paths.entries()) {
      current = path as typeof current
      statuses.push((await send(app, path, `ip-${index}@${DOMAIN}`, VISITOR_IP)).status)
    }
    expect(app.counted.authWorker).toEqual([])
    expect(statuses.slice(0, LIMIT)).not.toContain(429)
    expect(statuses[LIMIT]).toBe(429)
  })

  it('同一邮箱换着 IP 在这组接口间切换，合计到限额就拒绝，登录 Worker 不计数', async () => {
    const app = deployment(true, { limit: LIMIT })
    passTurnstile()
    const statuses: number[] = []
    for (const [index, path] of paths.entries()) {
      current = path as typeof current
      statuses.push((await send(app, path, `same@${DOMAIN}`, `198.51.100.${index + 1}`)).status)
    }
    expect(app.counted.authWorker).toEqual([])
    expect(app.counted.web.filter((key) => key.startsWith('auth:email:'))).toHaveLength(
      paths.length,
    )
    expect(statuses.slice(0, LIMIT)).not.toContain(429)
    expect(statuses[LIMIT]).toBe(429)
  })
})

describe('转发前的检查与就地执行一致', () => {
  const body = { email: `Not-Registered@${DOMAIN}`, password: 'wrong-password-1' }
  const otp = { ...body, otp: '000000' }
  /** 按发生顺序记下扣额度与人机验证；siteverify 由 verify 决定 */
  function traced(forwarded: boolean, verify: () => Promise<Response>, limit?: number) {
    const app = deployment(forwarded, limit === undefined ? {} : { limit })
    const steps: string[] = []
    const track = (side: 'web' | 'authWorker') => {
      const keys = app.counted[side]
      const push = keys.push.bind(keys)
      keys.push = (...items) => {
        steps.push(...items.map((key) => `${side} ${key.split(':').slice(0, 2).join(':')}`))
        return push(...items)
      }
    }
    track('web')
    track('authWorker')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      steps.push('turnstile')
      return verify()
    })
    return { app, steps }
  }
  const ok = (name: string) => async () => Response.json({ success: true, action: name })
  const post = (
    app: ReturnType<typeof deployment>,
    path: string,
    data: object | string,
    headers: Record<string, string> = {},
  ) =>
    app.web(`/api/auth${path}`, {
      method: 'POST',
      body: typeof data === 'string' ? data : JSON.stringify(data),
      headers,
    })
  /** 访客看到的结果；去掉每次都不同的请求 ID、nonce 与只有转发才有的耗时 */
  const seen = async (response: Response) => {
    const headers = Object.fromEntries(response.headers)
    for (const name of ['x-request-id', 'server-timing', 'content-security-policy-report-only'])
      delete headers[name]
    return { status: response.status, headers, body: await response.text() }
  }
  const ALL = ['web auth:ip', 'turnstile', 'web auth:email']

  it.each([
    ['通过后执行接口', '/sign-in/email', ok('sign-in'), {}, undefined, 401, ALL],
    [
      '没有令牌',
      '/sign-in/email',
      ok('sign-in'),
      { 'x-turnstile-token': '' },
      undefined,
      403,
      [ALL[0]],
    ],
    ['令牌的动作名不符', '/sign-in/email', ok('sign-up'), {}, undefined, 403, ALL.slice(0, 2)],
    [
      '人机验证服务不可用',
      '/sign-in/email',
      async () => new Response(null, { status: 500 }),
      {},
      undefined,
      503,
      ALL.slice(0, 2),
    ],
    ['IP 额度用完', '/sign-in/email', ok('sign-in'), {}, 0, 429, [ALL[0]]],
    ['只扣额度的消费接口', '/email-otp/verify-email', ok(''), {}, undefined, 400, [ALL[0], ALL[2]]],
    [
      '伪造的会话 Cookie 不能免人机验证',
      '/send-verification-email',
      ok('sign-in'),
      { cookie: '__Secure-better-auth.session_token=forged.signature' },
      undefined,
      403,
      ALL.slice(0, 2),
    ],
  ] as const)('%s', async (_name, path, verify, headers, limit, status, expected) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const results = []
    for (const forwarded of [true, false]) {
      const { app, steps } = traced(forwarded, verify, limit)
      const response = await post(app, path, otp, headers)
      expect(steps).toEqual(expected)
      // 没通过的请求不转发
      const executed = status === 401 || status === 400
      expect(app.forwards()).toBe(forwarded && executed ? 1 : 0)
      results.push(await seen(response))
    }
    expect(results[0]?.status).toBe(status)
    expect(results[0]).toEqual(results[1])
  })

  it('邮箱额度用完：在人机验证之后才拒绝，登录 Worker 收不到', async () => {
    for (const forwarded of [true, false]) {
      const { app, steps } = traced(forwarded, ok('sign-in'), 1)
      expect((await post(app, '/sign-in/email', body)).status).toBe(401)
      const second = await post(app, '/sign-in/email', body, { 'cf-connecting-ip': '198.51.100.9' })
      expect(second.status).toBe(429)
      expect(await second.json()).toMatchObject({ code: 'RATE_LIMITED' })
      expect(steps).toEqual([...ALL, ...ALL])
      expect(app.forwards()).toBe(forwarded ? 1 : 0)
    }
  })

  it('路径写法：两种部署结果相同，凡是执行到的接口都先在 web 扣过额度', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const variants = ['/sign-in/email', '/email-otp/verify-email'].flatMap((path) => [
      path,
      `${path}/`,
      `${path}//`,
      `/${path}`,
      path.replace(/\/(?=[^/]*$)/, '//'),
      path.replace(/\/(?=[^/]*$)/, '%2F'),
      path.replace('i', '%69'),
      path.replace('-', '%2D'),
      path.toUpperCase(),
      `/x/..${path}`,
      `/.${path}`,
      `${path}?a=/get-session`,
      `${path};x`,
      `${path}%20`,
    ])
    for (const path of variants) {
      const near = traced(true, ok('sign-in'))
      const forwarded = await seen(await post(near.app, path, otp))
      const local = traced(false, ok('sign-in'))
      const inPlace = await seen(await post(local.app, path, otp))
      expect(forwarded, path).toEqual(inPlace)
      expect(near.steps, path).toEqual(local.steps)
      expect(near.app.counted.authWorker, path).toHaveLength(0)
      if (![404, 405].includes(forwarded.status))
        expect(near.app.counted.web[0], path).toBe(`auth:ip:${VISITOR_IP}`)
    }
  })

  it('正文不合法、类型不对、方法不对：两种部署结果相同', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const attempts: ((app: ReturnType<typeof deployment>) => Promise<Response>)[] = [
      (app) => post(app, '/sign-in/email', '{'),
      (app) => post(app, '/sign-in/email', '[]'),
      (app) => post(app, '/sign-in/email', 'null'),
      (app) => post(app, '/sign-in/email', { email: ['a@example.com'], password: 'x' }),
      (app) => post(app, '/sign-in/email', 'email=a', { 'content-type': 'text/plain' }),
      (app) => app.web('/api/auth/sign-in/email'),
      (app) => app.web('/api/auth/sign-in/no-such', { method: 'POST', body: '{}' }),
    ]
    for (const [index, attempt] of attempts.entries()) {
      const near = traced(true, ok('sign-in'))
      const forwarded = await seen(await attempt(near.app))
      const local = traced(false, ok('sign-in'))
      expect(forwarded, `${index}`).toEqual(await seen(await attempt(local.app)))
      expect(near.steps, `${index}`).toEqual(local.steps)
    }
  })

  it('发验证邮件带账号标记而未登录：先扣 IP 再报 401，不做人机验证也不转发', async () => {
    for (const forwarded of [true, false]) {
      const { app, steps } = traced(forwarded, ok('verify-email'))
      const response = await post(app, '/send-verification-email', body, {
        [ACCOUNT_USER_HEADER]: newId(),
      })
      expect(response.status).toBe(401)
      expect(steps).toEqual([ALL[0]])
      expect(app.forwards()).toBe(0)
    }
  })

  // 本站关闭两步验证，这里临时打开。带着会话提交第二步时先核对会话，被拒的不扣额度（review-485）
  describe('两步验证第二步', () => {
    const password = 'correct-horse-battery-staple'
    const auth = templateConfig.auth as { twoFactor: boolean }
    const original = auth.twoFactor
    beforeEach(() => {
      auth.twoFactor = true
    })
    afterEach(() => {
      auth.twoFactor = original
    })
    /** 建一个开好两步验证的账号，返回会话 Cookie、第二步 Cookie 与备用码 */
    const enroll = async (name: string) => {
      const email = `${name}@${DOMAIN}`
      const { app } = traced(false, ok('sign-up'))
      const signUp = await post(app, '/sign-up/email', { email, password, name: 'n' })
      const session = cookies(signUp)
      const [row] = await sql<{ id: string }[]>`select id from "user" where email = ${email}`
      const id = row?.id ?? ''
      const enabled = await post(app, '/two-factor/enable', { password }, { cookie: session })
      const { backupCodes } = (await enabled.json()) as { backupCodes: string[] }
      await sql`update "user" set two_factor_enabled = true where id = ${id}`
      await sql`update two_factor set verified = true where user_id = ${id}`
      vi.restoreAllMocks()
      const signIn = traced(false, ok('sign-in')).app
      const pendingStep = cookies(await post(signIn, '/sign-in/email', { email, password }))
      return { id, session, pendingStep, code: backupCodes[0] }
    }
    const IP = ['web auth:ip']

    it.each([
      ['封禁账号', '额度充足', undefined, 403, 'USER_BANNED', []],
      ['封禁账号', '额度用完', 0, 403, 'USER_BANNED', []],
      ['模拟登录的会话', '额度充足', undefined, 403, 'IMPERSONATION_FORBIDDEN', []],
      ['模拟登录的会话', '额度用完', 0, 403, 'IMPERSONATION_FORBIDDEN', []],
      ['正常第二步', '额度充足', undefined, 200, undefined, [...IP, 'turnstile']],
      ['正常第二步', '额度用完', 0, 429, 'RATE_LIMITED', IP],
    ] as const)('%s，%s：两种部署逐项一致', async (who, quota, limit, status, code, expected) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const results = []
      for (const forwarded of [true, false]) {
        const user = await enroll(`${newId()}`)
        if (who === '封禁账号') await sql`update "user" set banned = true where id = ${user.id}`
        if (who === '模拟登录的会话')
          await sql`update session set impersonated_by = ${user.id} where user_id = ${user.id}`
        const { app, steps } = traced(forwarded, ok('two-factor'), limit)
        const response = await post(
          app,
          '/two-factor/verify-backup-code',
          { code: user.code },
          { cookie: who === '正常第二步' ? user.pendingStep : user.session },
        )
        const label = `${who}，${quota}，${forwarded ? '有' : '没有'}登录 Worker`
        const { headers, body: text } = await seen(response.clone())
        expect(steps, label).toEqual(expected)
        expect(response.status, label).toBe(status)
        expect((JSON.parse(text) as { code?: string }).code, label).toBe(code)
        expect(app.forwards(), label).toBe(0)
        // 登录成功的正文与 Cookie 每次不同，只比 Cookie 名
        const names = response.headers.getSetCookie().map((line) => line.split('=')[0])
        if (status === 200) expect(names.join()).toContain('session_token')
        delete headers['set-cookie']
        results.push({ status, names, headers, body: status === 200 ? null : text })
      }
      expect(results[0]).toEqual(results[1])
    })
  })

  it('限流服务出错时拒绝，不转发', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { app } = traced(true, ok('sign-in'))
    app.counted.web.push = () => {
      throw new Error('rate limit binding failed')
    }
    expect((await post(app, '/sign-in/email', body)).status).toBe(500)
    expect(app.forwards()).toBe(0)
  })
})

describe('伪造与越权', () => {
  /** 直接按内部格式调用登录 Worker */
  const internal = (app: ReturnType<typeof deployment>, change: object, headers = {}) =>
    app.call(
      new Request('https://auth-worker.internal/', {
        method: 'POST',
        body: `${JSON.stringify({
          v: 1,
          requestId: newId(),
          url: `${ORIGIN}/api/auth/sign-in/email`,
          method: 'POST',
          headers: Object.entries({
            origin: ORIGIN,
            'content-type': 'application/json',
            'cf-connecting-ip': VISITOR_IP,
            'x-turnstile-token': 'token',
            ...headers,
          }),
          secrets: SECRETS,
          ...change,
        })}\n${JSON.stringify({ email: `x@${DOMAIN}`, password: 'wrong-password-1' })}`,
      }),
      app.authWorkerEnv,
    )

  it('没有已检查标记（旧版 web），或标记写在访客的请求头里：登录 Worker 照旧自己检查', async () => {
    mockProviders('x@example.com')
    action = 'sign-in'
    for (const [change, headers] of [
      [{}, {}],
      [{}, { checked: 'true', 'x-checked': 'true' }],
      [{ checked: 'true' }, {}],
    ]) {
      const app = deployment(true)
      siteverify = []
      expect((await internal(app, change ?? {}, headers)).status).toBe(401)
      expect(app.counted.authWorker).toHaveLength(2)
      expect(siteverify).toHaveLength(1)
    }
    const app = deployment(true)
    siteverify = []
    expect((await internal(app, { checked: true })).status).toBe(401)
    expect(app.counted.authWorker).toEqual([])
    expect(siteverify).toHaveLength(0)
  })

  const forged = (secret: string) =>
    `${JSON.stringify({
      v: 1,
      requestId: 'forged',
      url: `${ORIGIN}/api/auth/ok`,
      method: 'GET',
      headers: [['cf-connecting-ip', '1.2.3.4']],
      secrets: { BETTER_AUTH_SECRET: secret },
    })}\n`

  it('公开的 web 不认内部格式的请求：按普通请求处理，IP 仍是边缘给的', async () => {
    const app = deployment(true)
    mockProviders('x@example.com')
    action = 'sign-in'
    const response = await app.web('/api/auth/sign-in/email', {
      method: 'POST',
      body: forged(SECRETS.BETTER_AUTH_SECRET),
    })
    expect(response.status).toBe(400)
    expect(Object.values(app.counted).flat()).not.toContain('auth:ip:1.2.3.4')
  })

  it('登录 Worker 对普通访问一律 404；密钥不全时 500，不处理登录', async () => {
    const app = deployment(true)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const plain = await app.call(new Request(`${ORIGIN}/api/auth/ok`), app.authWorkerEnv)
    expect(plain.status).toBe(404)
    const page = await app.call(new Request(`${ORIGIN}/`), app.authWorkerEnv)
    expect(page.status).toBe(404)
    const fake = await app.call(
      new Request('https://auth-worker.internal/', {
        method: 'POST',
        body: forged('x'.repeat(40)),
      }),
      app.authWorkerEnv,
    )
    expect(fake.status).toBe(500)
  })
})

/** 发积分（同一 change）：账号和会话写好之后、响应返回之前发完。两种部署共用一段处理，这里用登录 Worker 那种。 */
describe('登录返回前发完积分', () => {
  const password = 'correct-horse-battery-staple'
  const accountId = async (email: string) => {
    const [row] = await sql<{ id: string }[]>`select id from "user" where email = ${email}`
    if (!row) throw new Error(`没有账号 ${email}`)
    return row.id
  }
  const grants = async (id: string) =>
    (
      await sql`select source, amount from credit_grant where workspace_id = ${id} order by source`
    ).map((row) => `${row.source}:${row.amount}`)
  const BOTH = ['daily:5', 'signup:15']
  const sessions = async (id: string) =>
    (await sql`select count(*)::int as n from session where user_id = ${id}`)[0]?.n
  /** 回到「符合资格但没领到」：删掉已发的 */
  const unclaim = async (id: string) => {
    await sql`delete from credit_daily_claim where user_id = ${id}`
    await sql`delete from credit_ledger where workspace_id = ${id}`
    await sql`delete from credit_grant where workspace_id = ${id}`
  }
  const post = (
    app: ReturnType<typeof deployment>,
    path: string,
    body: object,
    { cookie = '', origin = ORIGIN } = {},
  ) => {
    action = AUTH_TURNSTILE_ACTIONS[path as keyof typeof AUTH_TURNSTILE_ACTIONS] ?? ''
    return app.web(
      `/api/auth${path}`,
      { method: 'POST', body: JSON.stringify(body), headers: { cookie } },
      origin,
    )
  }
  const sendOtp = async (
    app: ReturnType<typeof deployment>,
    email: string,
    type = 'sign-in',
    origin = ORIGIN,
  ) => {
    const path = '/email-otp/send-verification-otp'
    expect((await post(app, path, { email, type }, { origin })).status).toBe(200)
    return app.mails.at(-1)?.props?.otp
  }
  const otpSignIn = async (app: ReturnType<typeof deployment>, email: string, origin = ORIGIN) => {
    const otp = await sendOtp(app, email, 'sign-in', origin)
    const response = await post(app, '/sign-in/email-otp', { email, otp }, { origin })
    expect(response.status).toBe(200)
    return response
  }
  const passwordSignIn = async (app: ReturnType<typeof deployment>, email: string) => {
    const response = await post(app, '/sign-in/email', { email, password })
    expect(response.status).toBe(200)
    return response
  }
  const signUp = async (app: ReturnType<typeof deployment>, email: string) => {
    const response = await post(app, '/sign-up/email', { email, password, name: '王' })
    expect(response.status).toBe(200)
    return response
  }

  it('验证码、Google 首次登录，密码注册后验证邮箱：响应返回时会话与 15+5 积分都在', async () => {
    const app = deployment(true)
    const otp = `first-otp@${DOMAIN}`
    mockProviders(otp)
    await otpSignIn(app, otp)
    expect(await grants(await accountId(otp))).toEqual(BOTH)
    expect(await sessions(await accountId(otp))).toBe(1)

    vi.restoreAllMocks()
    const viaGoogle = `first-google@${DOMAIN}`
    mockProviders(viaGoogle)
    expect((await google(app)).callback.status).toBe(302)
    expect(await grants(await accountId(viaGoogle))).toEqual(BOTH)
    expect(await sessions(await accountId(viaGoogle))).toBe(1)

    const viaPassword = `first-password@${DOMAIN}`
    const cookie = cookies(await signUp(app, viaPassword))
    const id = await accountId(viaPassword)
    expect(await grants(id)).toEqual([])
    const code = await sendOtp(app, viaPassword, 'email-verification')
    const verified = await post(
      app,
      '/email-otp/verify-email',
      { email: viaPassword, otp: code },
      { cookie },
    )
    expect(verified.status).toBe(200)
    expect(await grants(id)).toEqual(BOTH)
    expect(await sessions(id)).toBeGreaterThan(0)
  })

  it.each(['web', 'authWorker'] as const)(
    '返回前断开：只靠 %s 一侧登记的任务，账号、会话与积分也都做完',
    async (side) => {
      const app = deployment(true)
      const email = `gone-${side.toLowerCase()}@${DOMAIN}`
      mockProviders(email)
      const otp = await sendOtp(app, email)
      await background()
      pending.web.length = 0
      pending.authWorker.length = 0
      // 不等响应：断开后平台只等登记到 waitUntil 的任务
      void post(app, '/sign-in/email-otp', { email, otp })
      await vi.waitFor(() => expect(pending[side]).not.toHaveLength(0))
      await background(pending[side])
      const id = await accountId(email)
      expect(await grants(id)).toEqual(BOTH)
      expect(await sessions(id)).toBe(1)
    },
  )

  it('验证码、Google、密码、两步验证第二步登录都会补发漏掉的注册赠送，补过的不再发', async () => {
    const app = deployment(true)
    const email = `backfill@${DOMAIN}`
    mockProviders(email)
    await google(app)
    const id = await accountId(email)
    for (const signIn of [() => otpSignIn(app, email), () => google(app)]) {
      await unclaim(id)
      await signIn()
      expect(await grants(id)).toEqual(['signup:15'])
      await signIn()
      expect(await grants(id)).toEqual(['signup:15'])
    }

    const other = `backfill-password@${DOMAIN}`
    const cookie = cookies(await signUp(app, other))
    const otherId = await accountId(other)
    // 邮箱还没验证，不发
    await passwordSignIn(app, other)
    expect(await grants(otherId)).toEqual([])
    await sql`update "user" set email_verified = true where id = ${otherId}`
    await passwordSignIn(app, other)
    expect(await grants(otherId)).toEqual(['signup:15'])

    // 本站关闭两步验证，这里临时打开：第一步不发，第二步通过后才发
    const auth = templateConfig.auth as { twoFactor: boolean }
    const original = auth.twoFactor
    auth.twoFactor = true
    try {
      const enabled = await post(app, '/two-factor/enable', { password }, { cookie })
      expect(enabled.status).toBe(200)
      const { backupCodes } = (await enabled.json()) as { backupCodes: string[] }
      await sql`update "user" set two_factor_enabled = true where id = ${otherId}`
      await sql`update two_factor set verified = true where user_id = ${otherId}`
      await unclaim(otherId)
      const first = await passwordSignIn(app, other)
      expect(await first.json()).toMatchObject({ twoFactorRedirect: true })
      expect(await grants(otherId)).toEqual([])
      const second = await post(
        app,
        '/two-factor/verify-backup-code',
        { code: backupCodes[0] },
        { cookie: cookies(first) },
      )
      expect(second.status).toBe(200)
      expect(await grants(otherId)).toEqual(['signup:15'])
    } finally {
      auth.twoFactor = original
    }
  })

  it('老用户、同一邮箱已领过的登录后不发', async () => {
    const app = deployment(true)
    const email = `old@${DOMAIN}`
    mockProviders(email)
    await otpSignIn(app, email)
    const id = await accountId(email)
    await unclaim(id)
    await sql`update "user" set created_at = '2026-11-01' where id = ${id}`
    await otpSignIn(app, email)
    expect(await grants(id)).toEqual([])

    // 两站账户独立，赠送按邮箱共用：东方站先领，西方站再登录不发
    const shared = `shared@${DOMAIN}`
    await otpSignIn(app, shared)
    await otpSignIn(app, shared, 'https://arcanumber.com')
    const ids = await sql<{ id: string }[]>`select id from "user" where email = ${shared}`
    expect(ids).toHaveLength(2)
    expect((await Promise.all(ids.map((row) => grants(row.id)))).flat().sort()).toEqual(BOTH)
  })

  it('登录补发与手动领取同时进行，只到账一次', async () => {
    const app = deployment(true)
    const email = `race@${DOMAIN}`
    mockProviders(email)
    await otpSignIn(app, email)
    const id = await accountId(email)
    await unclaim(id)
    const clients = Array.from({ length: 4 }, () => createDb(HYPERDRIVE))
    await Promise.all([
      otpSignIn(app, email),
      ...clients.map((client) =>
        grantSignupBonus({ db: client, userId: id, config: { signupBonusCredits: 15 } }),
      ),
    ])
    expect(await grants(id)).toEqual(['signup:15'])
  })

  it('发放出错只记日志，登录成功；下次登录补上且只发一次', async () => {
    const app = deployment(true)
    const email = `failed@${DOMAIN}`
    mockProviders(email)
    await otpSignIn(app, email)
    const id = await accountId(email)
    await unclaim(id)
    // 没有个人空间成员关系时发放会抛错
    await sql`update member set role = 'member' where user_id = ${id}`
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await otpSignIn(app, email)
    expect(cookies(response)).toContain('session_token=')
    expect(errors.mock.calls.flat().join('\n')).toContain('credits.signup.grant_failed')
    expect(await grants(id)).toEqual([])
    await sql`update member set role = 'owner' where user_id = ${id}`
    await otpSignIn(app, email)
    await otpSignIn(app, email)
    expect(await grants(id)).toEqual(['signup:15'])
  })

  /** 占住账户锁：发每日积分与注册赠送都要先拿它 */
  const holdAccount = async (id: string) => {
    const holder = createDb(HYPERDRIVE).$client
    let release = () => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    let locked = (_pid: number) => {}
    const ready = new Promise<number>((resolve) => {
      locked = resolve
    })
    const held = holder.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended(${`owner:${id}`}, 0))`
      const [row] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`
      locked(row?.pid ?? 0)
      await released
    })
    const pid = await ready
    return {
      /** 掐断正在等锁的连接，相当于平台中止了后台任务 */
      abortWaiting: () =>
        sql`select pg_terminate_backend(pid) from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))`,
      release: async () => {
        release()
        await held
        await holder.end()
      },
    }
  }
  /** 一直等不到响应时按失败处理，不拖到用例超时 */
  const timed = async (request: Promise<Response>) => {
    const started = Date.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    const response = await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('10 秒内没有拿到登录响应')), 10_000)
      }),
    ]).finally(() => clearTimeout(timer))
    return { response, ms: Date.now() - started }
  }
  const sessionEmail = async (app: ReturnType<typeof deployment>, response: Response) => {
    const session = await app.web('/api/auth/get-session', {
      headers: { cookie: cookies(response) },
    })
    return ((await session.json()) as { user?: { email: string } } | null)?.user?.email
  }

  describe.each([
    ['转到登录 Worker', true, 'authWorker'],
    ['就地执行', false, 'web'],
  ] as const)('账户锁被占住：%s', (_name, forwarded, side) => {
    it('约 3 秒返回登录结果且会话有效；放锁后只靠后台登记，两笔各到账一次', async () => {
      const app = deployment(forwarded)
      const email = `held-${forwarded}@${DOMAIN}`
      mockProviders(email)
      await signUp(app, email)
      const id = await accountId(email)
      const otp = await sendOtp(app, email, 'email-verification')
      await background()
      pending.web.length = 0
      pending.authWorker.length = 0
      const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const lock = await holdAccount(id)
      try {
        const { response, ms } = await timed(post(app, '/email-otp/verify-email', { email, otp }))
        expect(response.status).toBe(200)
        expect(ms).toBeGreaterThan(2900)
        expect(await sessionEmail(app, response)).toBe(email)
        expect(await grants(id)).toEqual([])
        const logged = warnings.mock.calls.flat().map(String)
        const timeouts = logged.filter((line) => line.includes('credits.sign_in.deferred'))
        expect(timeouts).toHaveLength(1)
        expect(timeouts[0]).not.toContain(email)
        expect(timeouts[0]).not.toContain(id)
      } finally {
        await lock.release()
      }
      await background(pending[side])
      expect(await grants(id)).toEqual(BOTH)
      await otpSignIn(app, email)
      expect(await grants(id)).toEqual(BOTH)
    }, 30_000)

    it('锁一直不放、后台也没办成：登录成功，下次登录补上且只发一次', async () => {
      const app = deployment(forwarded)
      const email = `stuck-${forwarded}@${DOMAIN}`
      mockProviders(email)
      await otpSignIn(app, email)
      const id = await accountId(email)
      await unclaim(id)
      const otp = await sendOtp(app, email)
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
      const lock = await holdAccount(id)
      try {
        const { response } = await timed(post(app, '/sign-in/email-otp', { email, otp }))
        expect(response.status).toBe(200)
        expect(await sessionEmail(app, response)).toBe(email)
        await lock.abortWaiting()
        // 后台那份出错已处理：登记的任务正常结束，只留日志
        await background()
        expect(errors.mock.calls.flat().join('\n')).toContain('credits.signup.grant_failed')
        expect(await grants(id)).toEqual([])
      } finally {
        await lock.release()
      }
      await otpSignIn(app, email)
      expect(await grants(id)).toEqual(['signup:15'])
      await otpSignIn(app, email)
      expect(await grants(id)).toEqual(['signup:15'])
    }, 30_000)
  })
})
