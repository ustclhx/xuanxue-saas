import type { KeyValueStore } from '@xuanxue/platform'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hotp, totpStep } from '../src/admin-step-up.ts'
import {
  cookieHeader,
  decodeBase32,
  PASSWORD,
  setup,
  signUpBody,
  testUsers,
  withoutCookieCache,
} from './helpers.ts'

// 会改写会话的接口在登录 Worker（数据库旁边）执行，读会话在访客附近（openspec move-sign-in-near-database）。
// KV 只在写入的机房立即可见。这里取最坏情形：两边各有一份 KV，访客附近那份停在操作之前，永远等不到更新。

const users = testUsers('session-regions')
beforeAll(() => users.start())
afterAll(() => users.cleanup())

function region(twoFactor = true) {
  const values = new Map<string, string>()
  const cache = {
    get: async (key: string) => values.get(key) ?? null,
    put: async (key: string, value: string) => void values.set(key, value),
    delete: async (key: string) => void values.delete(key),
  } as KeyValueStore
  const app = setup({
    cache,
    rateLimiter: undefined,
    config: { auth: { turnstile: false, twoFactor } },
  })
  return { values, app }
}

async function account(label: string) {
  const far = region()
  const near = region()
  const email = users.email(label)
  const signIn = async () => {
    const response = await far.app.post('/sign-in/email', { email, password: PASSWORD })
    expect(response.status).toBe(200)
    return cookieHeader(response)
  }
  const signUp = await far.app.post('/sign-up/email', signUpBody(email))
  expect(signUp.status).toBe(200)
  const cookie = cookieHeader(signUp)
  const other = await signIn()
  /** 访客附近已有全部会话副本，之后的改写只发生在另一边 */
  const settle = () => {
    for (const [key, value] of far.values) near.values.set(key, value)
  }
  settle()
  const read = async (side: typeof near, value: string) => {
    const response = await side.app.get('/get-session', { cookie: withoutCookieCache(value) })
    expect(response.status).toBe(200)
    return (await response.json()) as {
      user: { emailVerified: boolean; twoFactorEnabled?: boolean | null; name: string }
    } | null
  }
  const code = async (type: 'email-verification' | 'forget-password') => {
    const sent = await far.app.post('/email-otp/send-verification-otp', { email, type })
    expect(sent.status).toBe(200)
    const mail = far.app.sent.findLast((message) => message.type === 'otp')
    return mail?.type === 'otp' ? mail.otp : ''
  }
  return { far, near, email, cookie, other, read, code }
}

describe('访客附近的旧会话副本', () => {
  it('没启用两步验证插件时，账户的两步验证字段不进会话返回，也不进 Cookie', async () => {
    const { app, values } = region(false)
    const email = users.email('registered-fields')
    const signUp = await app.post('/sign-up/email', signUpBody(email))
    expect(signUp.status).toBe(200)
    // 确实读的是 KV 副本这条路
    expect([...values.values()].some((value) => value.includes('"session"'))).toBe(true)
    const response = await app.get('/get-session', {
      cookie: withoutCookieCache(cookieHeader(signUp)),
    })
    const body = (await response.json()) as { user: Record<string, unknown> }
    expect(body.user).toMatchObject({ email, emailVerified: false })
    expect(body.user).not.toHaveProperty('twoFactorEnabled')
    const cached = response.headers
      .getSetCookie()
      .map((cookie) => /session_data=([^;]+)/.exec(cookie)?.[1])
      .filter((value) => value !== undefined)
    expect(cached.length).toBeGreaterThan(0)
    for (const value of cached) {
      const text = Buffer.from(decodeURIComponent(value), 'base64url').toString()
      expect(text).toContain(email)
      expect(text).not.toContain('twoFactorEnabled')
    }
  })

  it('验证邮箱后立即是已验证，之后在附近改资料也不会把旧状态写回去', async () => {
    const a = await account('verify')
    expect((await a.read(a.near, a.cookie))?.user.emailVerified).toBe(false)
    const verified = await a.far.app.post(
      '/email-otp/verify-email',
      { email: a.email, otp: await a.code('email-verification') },
      { cookie: a.cookie },
    )
    expect(verified.status).toBe(200)
    for (const cookie of [a.cookie, a.other])
      expect((await a.read(a.near, cookie))?.user.emailVerified).toBe(true)

    const renamed = await a.near.app.post(
      '/update-user',
      { name: 'Renamed' },
      { cookie: withoutCookieCache(a.cookie) },
    )
    expect(renamed.status).toBe(200)
    for (const side of [a.near, a.far])
      expect((await a.read(side, a.cookie))?.user).toMatchObject({
        emailVerified: true,
        name: 'Renamed',
      })
  })

  it('开启两步验证后立即是已开启，换下的会话不能再用', async () => {
    const a = await account('two-factor')
    const enabled = await a.near.app.post(
      '/two-factor/enable',
      { password: PASSWORD },
      { cookie: a.cookie },
    )
    expect(enabled.status).toBe(200)
    const { totpURI } = (await enabled.json()) as { totpURI: string }
    const secret = decodeBase32(new URL(totpURI).searchParams.get('secret') ?? '')
    const verified = await a.far.app.post(
      '/two-factor/verify-totp',
      { code: await hotp(secret, totpStep(new Date())) },
      { cookie: a.cookie },
    )
    expect(verified.status).toBe(200)
    expect((await a.read(a.near, cookieHeader(verified)))?.user.twoFactorEnabled).toBe(true)
    expect((await a.read(a.near, a.other))?.user.twoFactorEnabled).toBe(true)
    expect(await a.read(a.near, a.cookie)).toBeNull()
  })

  it('重置密码后，原来的会话在附近立即失效', async () => {
    const a = await account('reset')
    const reset = await a.far.app.post('/email-otp/reset-password', {
      email: a.email,
      otp: await a.code('forget-password'),
      password: `${PASSWORD}-new`,
    })
    expect(reset.status).toBe(200)
    for (const cookie of [a.cookie, a.other]) {
      const written = await a.near.app.post(
        '/update-user',
        { name: 'Renamed' },
        { cookie: withoutCookieCache(cookie) },
      )
      expect(written.status).toBe(401)
      expect(await a.read(a.near, cookie)).toBeNull()
    }
  })
})
