import { describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-start/server', () => ({ getRequest: vi.fn() }))

import { authErrorUrl } from './login-redirect.server.ts'

const EAST = 'https://ganjiday.com'

describe('Google 授权状态丢失时的去处', () => {
  const at = (search: string, cookie?: string) =>
    authErrorUrl(
      new Request(`${EAST}/api/auth/callback/google${search}`, {
        headers: cookie ? { cookie } : {},
      }),
    )
  it('按本站语言记录回到同语言登录页', () => {
    expect(at('?state=x', 'PARAGLIDE_LOCALE=ko')).toBe(`${EAST}/ko/login`)
    expect(at('?state=x')).toBe(`${EAST}/zh-hant/login`)
  })
  it('回调地址上的语言参数不参与', () => {
    expect(at('?state=x&lang=en', 'PARAGLIDE_LOCALE=ko')).toBe(`${EAST}/ko/login`)
    expect(at('?lang=en')).toBe(`${EAST}/zh-hant/login`)
  })
})
