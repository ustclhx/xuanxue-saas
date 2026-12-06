import { beforeEach, describe, expect, it, vi } from 'vitest'
import { signupLocale } from './signup-locale.server.ts'

const oauth = vi.hoisted(() => ({ state: null as null | Record<string, string> }))
vi.mock('better-auth/api', async (original) => ({
  ...(await original<typeof import('better-auth/api')>()),
  getOAuthState: vi.fn(async () => {
    if (!oauth.state) throw new Error('no oauth state')
    return oauth.state
  }),
}))

const EAST = 'https://ganjiday.com'
const WEST = 'https://arcanumber.com'
const referer = (url: string) => new Headers({ referer: url })
const signUp = (origin: string) => `${origin}/api/auth/sign-up/email`

beforeEach(() => {
  oauth.state = null
})

// 注册后首次进入应用区按注册入口的语言显示：两站各语言的注册 / 登录页都记成该语言
describe('邮箱注册与验证码登录：按同源 Referer 的语言前缀', () => {
  it.each([
    [EAST, '/ja/register', 'ja'],
    [EAST, '/ko/register', 'ko'],
    [EAST, '/zh-hans/register', 'zh-Hans'],
    [EAST, '/zh-hant/register', 'zh-Hant'],
    [EAST, '/ko/login?redirect=%2Faccount', 'ko'],
    [WEST, '/es/register', 'es'],
    // 西方站无前缀是英文
    [WEST, '/register', 'en'],
  ])('%s%s → %s', async (origin, path, expected) => {
    expect(await signupLocale(signUp(origin), referer(`${origin}${path}`))).toBe(expected)
  })

  it('不认另一站的语言、跨站来源、应用区来源与东方站的无前缀路径', async () => {
    expect(await signupLocale(signUp(EAST), referer(`${EAST}/es/register`))).toBeUndefined()
    expect(await signupLocale(signUp(WEST), referer(`${WEST}/ja/register`))).toBeUndefined()
    expect(await signupLocale(signUp(EAST), referer(`${WEST}/es/register`))).toBeUndefined()
    expect(await signupLocale(signUp(EAST), referer(`${EAST}/app/u-1`))).toBeUndefined()
    // 东方站英文只有落地页，没有无前缀的认证页与英文应用区
    expect(await signupLocale(signUp(EAST), referer(`${EAST}/`))).toBeUndefined()
    expect(await signupLocale(signUp(EAST), undefined)).toBeUndefined()
  })
})

describe('注册请求自带的语言：与入口推断同样按本站校验', () => {
  it('属于本站时采用', async () => {
    expect(await signupLocale(signUp(EAST), referer(`${EAST}/ja/register`), 'ko')).toBe('ko')
    expect(await signupLocale(signUp(WEST), referer(`${WEST}/register`), 'es')).toBe('es')
  })

  it('另一站或不存在的语言不写，改按入口页', async () => {
    expect(await signupLocale(signUp(EAST), referer(`${EAST}/ja/register`), 'es')).toBe('ja')
    expect(await signupLocale(signUp(EAST), referer(`${EAST}/ja/register`), 'fr')).toBe('ja')
    expect(await signupLocale(signUp(WEST), referer(`${WEST}/es/register`), 'ja')).toBe('es')
    expect(await signupLocale(signUp(EAST), undefined, 'es')).toBeUndefined()
  })
})

describe('Google 注册：按 OAuth state 中的发起页', () => {
  const callback = (origin: string) => `${origin}/api/auth/callback/google?code=x&state=y`

  it('errorURL 是发起的注册 / 登录页，优先于登录后去处', async () => {
    oauth.state = { errorURL: '/ja/register', callbackURL: '/account' }
    expect(await signupLocale(callback(EAST), referer('https://accounts.google.com/'))).toBe('ja')
    oauth.state = { errorURL: '/es/login?redirect=%2Faccount', callbackURL: '/account' }
    expect(await signupLocale(callback(WEST), undefined)).toBe('es')
  })

  it('errorURL 不可用时退到 callbackURL', async () => {
    oauth.state = { errorURL: 'https://evil.example/ja/login', callbackURL: '/zh-hans' }
    expect(await signupLocale(callback(EAST), undefined)).toBe('zh-Hans')
  })
})
