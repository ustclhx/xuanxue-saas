import { beforeEach, describe, expect, it, vi } from 'vitest'

const oauth = vi.hoisted(() => ({ state: null as { callbackURL: string } | null }))
vi.mock('better-auth/api', () => ({
  getOAuthState: async () => {
    if (!oauth.state) throw new Error('no request state')
    return oauth.state
  },
}))

const { unlockSignupEntry } = await import('./unlock-entry.server.ts')
const { signUnlockToken, unlockReturnPath } = await import('./unlock.ts')

const SECRET = 'test-secret-test-secret-test-secret'
const input = { kind: 'saju-full', share: { year: '1990' }, returnTo: '/ko/saju' }
const loginReferer = (token: string) =>
  `https://ganjiday.com/ko/login?redirect=${encodeURIComponent(unlockReturnPath('/ko/saju', token))}`

beforeEach(() => {
  oauth.state = null
})

describe('sign_up 的漏斗入口（unlock-login-funnel 决策 7）', () => {
  it('Google 回调：OAuth state 的回跳地址带有效令牌', async () => {
    const token = await signUnlockToken(SECRET, input)
    oauth.state = { callbackURL: unlockReturnPath('/ko/saju', token) }
    expect(await unlockSignupEntry(SECRET, new Headers())).toBe('unlock')
  })

  it('验证码 / 密码注册：同源 Referer 是带 redirect 的登录页', async () => {
    const token = await signUnlockToken(SECRET, input)
    const headers = new Headers({ host: 'ganjiday.com', referer: loginReferer(token) })
    expect(await unlockSignupEntry(SECRET, headers)).toBe('unlock')
  })

  it('跨站 Referer、伪造令牌、问 AI 的令牌与没有令牌都不计', async () => {
    const token = await signUnlockToken(SECRET, input)
    const chat = await signUnlockToken(SECRET, { ...input, intent: 'chat' })
    const other = new Headers({ host: 'arcanumber.com', referer: loginReferer(token) })
    expect(await unlockSignupEntry(SECRET, other)).toBeUndefined()
    const forged = new Headers({ host: 'ganjiday.com', referer: loginReferer(`${token}x`) })
    expect(await unlockSignupEntry(SECRET, forged)).toBeUndefined()
    const asked = new Headers({ host: 'ganjiday.com', referer: loginReferer(chat) })
    expect(await unlockSignupEntry(SECRET, asked)).toBeUndefined()
    const plain = new Headers({ host: 'ganjiday.com', referer: 'https://ganjiday.com/ko/login' })
    expect(await unlockSignupEntry(SECRET, plain)).toBeUndefined()
  })
})
