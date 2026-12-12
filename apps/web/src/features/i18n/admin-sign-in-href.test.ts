import { describe, expect, it } from 'vitest'
import { cookieName } from '../../paraglide/runtime.js'
import { adminSignInHref, SITE_LOCALE_COOKIE } from '../admin/sign-in-href.server.ts'

const EAST = 'https://ganjiday.com'
const WEST = 'https://arcanumber.com'

describe('后台退出后的登录页', () => {
  const href = (origin: string, saved: string | null, headers: Record<string, string> = {}) =>
    adminSignInHref(new Request(`${origin}/_serverFn/x`, { headers }), saved)
  const cookie = (locale: string) => ({ cookie: `a=1; ${SITE_LOCALE_COOKIE}=${locale}` })

  it('语言 Cookie 与站点运行时同名', () => {
    expect(SITE_LOCALE_COOKIE).toBe(cookieName)
  })

  it('没有前台语言记录时回退本站语言，后台页面的语言头不参与', () => {
    const admin = { referer: `${EAST}/admin/users`, 'x-page-lang': 'en', cookie: 'admin_locale=en' }
    expect(href(EAST, null, admin)).toBe('/zh-hant/login')
    expect(href(WEST, null, { cookie: 'admin_locale=zh' })).toBe('/login')
  })

  it('账号语言 → 来源公开页 → 语言 Cookie，只认本站的语言', () => {
    expect(href(EAST, 'ko', cookie('en'))).toBe('/ko/login')
    expect(href(EAST, null, { referer: `${EAST}/ja`, ...cookie('en') })).toBe('/ja/login')
    expect(href(EAST, null, cookie('en'))).toBe('/login')
    expect(href(EAST, 'es', cookie('zh-Hans'))).toBe('/zh-hans/login')
    expect(href(EAST, null, cookie('es'))).toBe('/zh-hant/login')
  })
})
