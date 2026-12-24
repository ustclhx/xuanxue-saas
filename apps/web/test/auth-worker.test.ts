import { env as bindings } from 'cloudflare:workers'
import {
  AUTH_TURNSTILE_ACTIONS,
  type FreshSession,
  PROTECTED_AUTH_PATHS,
  RATE_LIMIT_ONLY_AUTH_PATHS,
} from '@xuanxue/auth'
import { grantSignupBonus } from '@xuanxue/billing'
import { getCreditBalance } from '@xuanxue/credits'
import { createDb } from '@xuanxue/db'
import { createCloudflareKv } from '@xuanxue/platform/cloudflare'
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

import {
  SETTLE_WAIT_MS,
  settleNewAccountCredits,
  settleRecentSignIn,
} from '../src/features/billing/signup-settle.server.ts'
import { checkDailyCredits } from '../src/features/credits/daily.server.ts'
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
const db = createDb(bindings.HYPERDRIVE)
const sql = db.$client
const pending: Promise<unknown>[] = []
const ctx = {
  waitUntil: (task: Promise<unknown>) => void pending.push(task),
  passThroughOnException() {},
  props: {},
} as unknown as ExecutionContext
/** 等响应之后的事（发积分）做完；做的过程中可能又登记新的 */
async function background() {
  while (pending.length > 0) await pending.shift()
}

/** 两份 env 共用的资源，记录限流键与统计消息 */
function deployment(forwarded: boolean, { limit = Number.POSITIVE_INFINITY } = {}) {
  const kv = new Map<string, string>()
  // 限流绑定按执行机房各算各的：两边各用一份计数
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
    HYPERDRIVE: bindings.HYPERDRIVE,
    HYPERDRIVE_CACHED: bindings.HYPERDRIVE,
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
  const call = (request: Request, env: object) =>
    worker.fetch(
      request as unknown as Parameters<typeof worker.fetch>[0],
      env as Cloudflare.Env,
      ctx,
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
          return call(new Request(input, init), authWorkerEnv)
        },
      },
    }),
  }
  return {
    counted,
    events,
    mails,
    cache: createCloudflareKv(shared.CACHE as unknown as KVNamespace),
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

    await background()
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
    expect(app.counted[forwarded ? 'authWorker' : 'web'][0]).toBe(`auth:ip:${VISITOR_IP}`)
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

describe('防刷额度只有一份', () => {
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

  it('同一 IP 在这组接口间切换，合计到限额就拒绝，web 一侧不计数', async () => {
    const app = deployment(true, { limit: LIMIT })
    passTurnstile()
    const statuses: number[] = []
    for (const [index, path] of paths.entries()) {
      current = path as typeof current
      statuses.push((await send(app, path, `ip-${index}@${DOMAIN}`, VISITOR_IP)).status)
    }
    expect(app.counted.web).toEqual([])
    expect(statuses.slice(0, LIMIT)).not.toContain(429)
    expect(statuses[LIMIT]).toBe(429)
  })

  it('同一邮箱换着 IP 在这组接口间切换，合计到限额就拒绝，web 一侧不计数', async () => {
    const app = deployment(true, { limit: LIMIT })
    passTurnstile()
    const statuses: number[] = []
    for (const [index, path] of paths.entries()) {
      current = path as typeof current
      statuses.push((await send(app, path, `same@${DOMAIN}`, `198.51.100.${index + 1}`)).status)
    }
    expect(app.counted.web).toEqual([])
    expect(app.counted.authWorker.filter((key) => key.startsWith('auth:email:'))).toHaveLength(
      paths.length,
    )
    expect(statuses.slice(0, LIMIT)).not.toContain(429)
    expect(statuses[LIMIT]).toBe(429)
  })
})

describe('伪造与越权', () => {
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

/** 登录后发积分（同一 change）：补发、并发不重复、登录后第一眼的余额。入口两种部署共用，这里用登录 Worker 那种。 */
describe('登录之后发积分', () => {
  const password = 'correct-horse-battery-staple'
  const account = async (email: string) => {
    const [row] = await sql<{ id: string }[]>`select id from "user" where email = ${email}`
    if (!row) throw new Error(`没有账号 ${email}`)
    return row.id
  }
  const grants = async (id: string) =>
    (await sql`select source from credit_grant where workspace_id = ${id} order by source`).map(
      (row) => row.source,
    )
  /** 回到「符合资格但没领到」：删掉已发的 */
  const unclaim = async (id: string) => {
    await sql`delete from credit_daily_claim where user_id = ${id}`
    await sql`delete from credit_ledger where workspace_id = ${id}`
    await sql`delete from credit_grant where workspace_id = ${id}`
  }
  /** 把账户做成「很早以前注册、没有刚登录」，只剩登录补发这一条路 */
  const age = (id: string) =>
    sql`update "user" set updated_at = now() - interval '1 day' where id = ${id}`
  const otpSignIn = async (app: ReturnType<typeof deployment>, email: string, origin = ORIGIN) => {
    action = 'send-otp'
    const send = await app.web(
      '/api/auth/email-otp/send-verification-otp',
      {
        method: 'POST',
        body: JSON.stringify({ email, type: 'sign-in' }),
      },
      origin,
    )
    expect(send.status).toBe(200)
    action = 'sign-in-otp'
    const response = await app.web(
      '/api/auth/sign-in/email-otp',
      {
        method: 'POST',
        body: JSON.stringify({ email, otp: app.mails.at(-1)?.props?.otp }),
      },
      origin,
    )
    expect(response.status).toBe(200)
    return response
  }
  const passwordSignIn = async (app: ReturnType<typeof deployment>, email: string) => {
    action = 'sign-in'
    const response = await app.web('/api/auth/sign-in/email', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    })
    expect(response.status).toBe(200)
    return response
  }
  const freshSession = async (id: string): Promise<FreshSession> => {
    const row = await db.query.session.findFirst({
      where: (s, { eq }) => eq(s.userId, id),
      orderBy: (s, { desc }) => desc(s.createdAt),
      with: { user: true },
    })
    if (!row) throw new Error('没有会话')
    const { user, ...session } = row
    return { user, session }
  }

  it('发放卡住时登录照常返回，读余额的页面等到账后才读', async () => {
    const app = deployment(true)
    const email = `blocked@${DOMAIN}`
    mockProviders(email)
    await otpSignIn(app, email)
    await background()
    const id = await account(email)
    await unclaim(id)
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let locked = () => {}
    const ready = new Promise<void>((resolve) => {
      locked = resolve
    })
    // 占住发放要拿的 owner 锁：发放一定没做完
    const blocker = sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended(${`owner:${id}`}, 0))`
      locked()
      await held
    })
    await ready
    await otpSignIn(app, email)
    expect(await grants(id)).toEqual([])
    let read = false
    const page = settleRecentSignIn({
      db,
      cache: app.cache,
      background: ctx,
      fresh: await freshSession(id),
    }).then(() => {
      read = true
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(read).toBe(false)
    release()
    await Promise.all([blocker, page])
    expect(await grants(id)).toEqual(['daily', 'signup'])
    expect((await getCreditBalance(db, id)).available).toBe(20)
  })

  it('发放一直卡住时页面最多等几秒就打开，发放在后台做完', async () => {
    const app = deployment(true)
    const email = `stuck@${DOMAIN}`
    mockProviders(email)
    await otpSignIn(app, email)
    await background()
    const id = await account(email)
    await unclaim(id)
    const fresh = await freshSession(id)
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
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const started = Date.now()
    await settleRecentSignIn({ db, cache: app.cache, background: ctx, fresh })
    expect(Date.now() - started).toBeLessThan(SETTLE_WAIT_MS + 2_000)
    expect(warnings.mock.calls.flat().join('\n')).toContain('credits.signup.settle_slow')
    expect(await grants(id)).toEqual([])
    release()
    await blocker
    await background()
    expect(await grants(id)).toEqual(['daily', 'signup'])
  }, 15_000)

  it('首日每日积分没发成、注册赠送已到账时，进应用或看解锁卡会补上当天的每日积分', async () => {
    const app = deployment(true)
    const email = `daily-missed@${DOMAIN}`
    mockProviders(email)
    await otpSignIn(app, email)
    await background()
    const id = await account(email)
    await unclaim(id)
    await grantSignupBonus({ db, userId: id, config: { signupBonusCredits: 15 } })
    const { user, session } = await freshSession(id)
    // 应用区与解锁卡都在核对注册赠送之后调用 checkDailyCredits
    await settleRecentSignIn({ db, cache: app.cache, background: ctx, fresh: { user, session } })
    expect(await grants(id)).toEqual(['signup'])
    await checkDailyCredits({ db, cache: app.cache, user, session, enabled: true })
    expect(await grants(id)).toEqual(['daily', 'signup'])
  })

  it('验证码、Google、密码登录都会补发，补过的不再发', async () => {
    const app = deployment(true)
    const email = `backfill@${DOMAIN}`
    mockProviders(email)
    await google(app)
    await background()
    const id = await account(email)
    const signIns = {
      otp: () => otpSignIn(app, email),
      google: () => google(app),
    }
    for (const signIn of Object.values(signIns)) {
      await unclaim(id)
      await age(id)
      await signIn()
      await background()
      expect(await grants(id)).toEqual(['signup'])
      await signIn()
      await background()
      expect(await grants(id)).toEqual(['signup'])
    }
    // 密码账号：注册时邮箱未验证，不发；验证后下次登录补发
    const other = `backfill-password@${DOMAIN}`
    action = 'sign-up'
    await app.web('/api/auth/sign-up/email', {
      method: 'POST',
      body: JSON.stringify({ email: other, password, name: '王' }),
    })
    const otherId = await account(other)
    await passwordSignIn(app, other)
    await background()
    expect(await grants(otherId)).toEqual([])
    await sql`update "user" set email_verified = true where id = ${otherId}`
    await passwordSignIn(app, other)
    await background()
    expect(await grants(otherId)).toEqual(['signup'])
  })

  it('老用户、同一邮箱已领过的登录后不发', async () => {
    const app = deployment(true)
    const email = `old@${DOMAIN}`
    mockProviders(email)
    await otpSignIn(app, email)
    await background()
    const id = await account(email)
    await unclaim(id)
    await sql`update "user" set created_at = '2026-11-01', updated_at = '2026-11-01' where id = ${id}`
    await otpSignIn(app, email)
    await background()
    await settleRecentSignIn({
      db,
      cache: app.cache,
      background: ctx,
      fresh: await freshSession(id),
    })
    expect(await grants(id)).toEqual([])

    // 两站账户独立，赠送按邮箱共用：东方站先领，西方站再登录不发
    const shared = `shared@${DOMAIN}`
    await otpSignIn(app, shared)
    await background()
    await otpSignIn(app, shared, 'https://arcanumber.com')
    await background()
    const ids = await sql<{ id: string }[]>`select id from "user" where email = ${shared}`
    expect(ids).toHaveLength(2)
    const both = (await Promise.all(ids.map((row) => grants(row.id)))).flat().sort()
    expect(both).toEqual(['daily', 'signup'])
  })

  it('响应后的发放、登录补发、读余额前的核对与手动领取同时进行，只发一次', async () => {
    const app = deployment(true)
    const email = `race@${DOMAIN}`
    mockProviders(email)
    await otpSignIn(app, email)
    await background()
    const id = await account(email)
    await unclaim(id)
    const fresh = await freshSession(id)
    const clients = Array.from({ length: 4 }, () => createDb(bindings.HYPERDRIVE))
    await Promise.all([
      // 登录并补发
      otpSignIn(app, email).then(background),
      ...clients.flatMap((client) => [
        settleNewAccountCredits(client, id),
        settleRecentSignIn({
          db: client,
          cache: app.cache,
          background: ctx,
          fresh: { ...fresh, session: { ...fresh.session } },
        }),
        grantSignupBonus({ db: client, userId: id, config: { signupBonusCredits: 15 } }),
      ]),
    ])
    expect(await grants(id)).toEqual(['daily', 'signup'])
    expect((await getCreditBalance(db, id)).available).toBe(20)
  })

  it('发放失败只记日志，登录成功，下次登录补上', async () => {
    const app = deployment(true)
    const email = `failed@${DOMAIN}`
    mockProviders(email)
    await otpSignIn(app, email)
    await background()
    const id = await account(email)
    await unclaim(id)
    await sql`update "user" set banned = true, ban_expires = now() + interval '1 hour' where id = ${id}`
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await settleNewAccountCredits(db, id)).toBe(false)
    expect(errors.mock.calls.flat().join('\n')).toContain('credits.signup.grant_failed')
    await sql`update "user" set banned = false, ban_expires = null where id = ${id}`
    await otpSignIn(app, email)
    await background()
    expect(await grants(id)).toEqual(['signup'])
  })
})
