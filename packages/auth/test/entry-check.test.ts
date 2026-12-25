import { defineTemplateConfig } from '@xuanxue/config'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { ACCOUNT_USER_HEADER, checkAuthEntry, TURNSTILE_TOKEN_HEADER } from '../src/index.ts'
import {
  APP_URL,
  app,
  cookieHeader,
  countingRateLimiter,
  mockTurnstile,
  nextIp,
  PASSWORD,
  recordingDb,
  setup,
  signUpBody,
  TURNSTILE_DUMMY_TOKEN,
  testEnv,
  testUsers,
} from './helpers.ts'

// web 转给登录 Worker 之前的入口检查（checkAuthEntry）：在访客附近执行，每查一次库就跨洋一次
const users = testUsers('entry-check')
let siteverify: ReturnType<typeof mockTurnstile>
beforeAll(() => users.start())
beforeEach(() => {
  siteverify = mockTurnstile()
})
afterEach(() => vi.restoreAllMocks())
afterAll(() => users.cleanup())

function checker() {
  const { db, queries } = recordingDb({ max: 1 })
  const sendEmail = vi.fn(async () => {})
  const check = (path: string, body: object, headers: Record<string, string> = {}) =>
    checkAuthEntry(
      testEnv,
      db,
      {
        rateLimiter: countingRateLimiter(),
        clientIp: nextIp(),
        site: 'west',
        config: defineTemplateConfig({ app }),
        sendEmail,
      },
      new Request(`${APP_URL}/api/auth${path}`, {
        method: 'POST',
        headers: {
          origin: APP_URL,
          'content-type': 'application/json',
          [TURNSTILE_TOKEN_HEADER]: TURNSTILE_DUMMY_TOKEN,
          ...headers,
        },
        body: JSON.stringify(body),
      }),
    )
  /** 连接初始化时的类型查询不算 */
  const business = () => queries.filter(({ query }) => !query.includes('pg_catalog'))
  return { check, business, sendEmail }
}

it('通过时返回 null：不查库、不发信、不执行接口', async () => {
  const { check, business, sendEmail } = checker()
  const email = users.email('pass')
  for (const [path, body] of [
    ['/sign-up/email', signUpBody(email)],
    ['/sign-in/email', { email, password: PASSWORD }],
    ['/email-otp/send-verification-otp', { email, type: 'sign-in' }],
    ['/email-otp/verify-email', { email, otp: '000000' }],
    ['/sign-in/social', { provider: 'google' }],
  ] as const)
    expect(await check(path, body), path).toBeNull()
  expect(business()).toEqual([])
  expect(sendEmail).not.toHaveBeenCalled()
  expect(siteverify).toHaveBeenCalledTimes(3)
})

it('接口不存在时返回响应，不算通过', async () => {
  const { check } = checker()
  expect((await check('/no-such', {}))?.status).toBe(404)
  expect((await check('/email-otp/check-verification-otp', {}))?.status).toBe(404)
})

it('只有带账号标记的发验证邮件要查库，查一次', async () => {
  const email = users.email('marked')
  const cookie = cookieHeader(await setup().post('/sign-up/email', signUpBody(email)))
  siteverify.mockClear()
  const { check, business } = checker()
  const [me] = await setup().db.query.user.findMany({ where: (u, { eq }) => eq(u.email, email) })
  const marked = (id: string) =>
    check('/send-verification-email', { email }, { cookie, [ACCOUNT_USER_HEADER]: id })
  expect(await check('/send-verification-email', { email }, { cookie })).toBeNull()
  expect(business()).toEqual([])
  expect(await marked(me?.id ?? '')).toBeNull()
  expect(business()).toHaveLength(1)
  expect((await marked(crypto.randomUUID()))?.status).toBe(409)
  expect(siteverify).not.toHaveBeenCalled()
})
