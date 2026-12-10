import { describe, expect, it } from 'vitest'
import { languageHref } from './language-links.ts'

const siteLocales = ['zh-Hant', 'zh-Hans', 'ko']

/**
 * 语言控件各项的地址（多语言 SEO 规范 ML-08：普通链接，指向该语言的对应页面）。
 */
describe('languageHref', () => {
  it('本页 hreflang 中有该语言：用声明的地址（工具页各语言路径不同）', () => {
    const alternates = new Map([
      ['zh-Hant', encodeURI('/zh-hant/塔羅')],
      ['zh-Hans', encodeURI('/zh-hans/塔罗')],
      ['ko', encodeURI('/ko/타로')],
    ])
    const page = {
      locale: 'zh-Hant',
      pathname: '/塔羅',
      publicPath: encodeURI('/zh-hant/塔羅'),
      alternates,
      siteLocales,
    }
    expect(languageHref({ ...page, target: 'ko' })).toBe(encodeURI('/ko/타로'))
    expect(languageHref({ ...page, target: 'zh-Hans' })).toBe(encodeURI('/zh-hans/塔罗'))
    expect(languageHref({ ...page, target: 'zh-Hant' })).toBe(encodeURI('/zh-hant/塔羅'))
    // 东方站英文只有首页
    expect(languageHref({ ...page, target: 'en' })).toBe('/')
  })

  it('东方站各语言首页与英文首页 / 互指', () => {
    const alternates = new Map([
      ['zh-Hant', '/zh-hant'],
      ['zh-Hans', '/zh-hans'],
      ['ko', '/ko'],
      ['en', '/'],
    ])
    const home = { locale: 'en', pathname: '/en', publicPath: '/', alternates, siteLocales }
    expect(languageHref({ ...home, target: 'en' })).toBe('/')
    expect(languageHref({ ...home, target: 'zh-Hant' })).toBe('/zh-hant')
  })

  it('本页没有该语言的版本：去该语言首页', () => {
    const alternates = new Map([
      ['zh-Hant', encodeURI('/zh-hant/紫微斗數排盤')],
      ['zh-Hans', encodeURI('/zh-hans/紫微斗数排盘')],
    ])
    const page = {
      locale: 'zh-Hant',
      pathname: '/紫微斗數排盤',
      publicPath: encodeURI('/zh-hant/紫微斗數排盤'),
      alternates,
      siteLocales,
    }
    expect(languageHref({ ...page, target: 'ko' })).toBe('/ko')
    expect(languageHref({ ...page, target: 'en' })).toBe('/')
  })

  it('认证页没有 hreflang：同一页面换语言前缀并保留查询参数；英文未发布时 English 去首页', () => {
    const login = {
      locale: 'zh-Hant',
      pathname: '/login',
      publicPath: '/zh-hant/login',
      search: '?redirect=%2Fapp',
      alternates: null,
      siteLocales,
    }
    expect(languageHref({ ...login, target: 'ko' })).toBe('/ko/login?redirect=%2Fapp')
    expect(languageHref({ ...login, target: 'zh-Hant' })).toBe('/zh-hant/login?redirect=%2Fapp')
    expect(languageHref({ ...login, target: 'en' })).toBe('/')
  })

  it('带回跳地址的登录、注册页换语言时保留片段，其他页面不带', () => {
    const page = {
      locale: 'ko',
      search: '?redirect=%2Fapp%2Fu-1&error=x',
      hash: '#section-2',
      alternates: null,
      siteLocales: [...siteLocales, 'en'],
    }
    for (const name of ['/login', '/register']) {
      const auth = { ...page, pathname: name, publicPath: `/ko${name}` }
      expect(languageHref({ ...auth, target: 'en' })).toBe(
        `${name}?redirect=%2Fapp%2Fu-1#section-2`,
      )
      expect(languageHref({ ...auth, target: 'ko' })).toBe(
        `/ko${name}?redirect=%2Fapp%2Fu-1#section-2`,
      )
      expect(languageHref({ ...auth, search: '', target: 'en' })).toBe(name)
    }
    const reset = { ...page, pathname: '/reset-password', publicPath: '/ko/reset-password' }
    expect(languageHref({ ...reset, search: '?token=t', target: 'en' })).toBe(
      '/reset-password?token=t',
    )
  })

  it('东方站英文已发布：英文认证页与其他语言认证页互相切换，停在同一页并保留回跳地址', () => {
    const released = [...siteLocales, 'en']
    const zh = {
      locale: 'zh-Hant',
      pathname: '/login',
      publicPath: '/zh-hant/login',
      search: '?redirect=%2Fbazi-calculator',
      alternates: null,
      siteLocales: released,
    }
    expect(languageHref({ ...zh, target: 'en' })).toBe('/login?redirect=%2Fbazi-calculator')
    const en = { ...zh, locale: 'en', publicPath: '/login' }
    expect(languageHref({ ...en, target: 'en' })).toBe('/login?redirect=%2Fbazi-calculator')
    expect(languageHref({ ...en, target: 'ko' })).toBe('/ko/login?redirect=%2Fbazi-calculator')
    const reset = {
      ...en,
      pathname: '/reset-password',
      publicPath: '/reset-password',
      search: '?token=FAKE-TOKEN-1',
    }
    expect(languageHref({ ...reset, target: 'zh-Hans' })).toBe(
      '/zh-hans/reset-password?token=FAKE-TOKEN-1',
    )
  })

  it('认证页按页面保留参数：重置密码保留 token、邀请保留 id、登录保留 redirect，其余丢掉', () => {
    const reset = {
      locale: 'zh-Hant',
      pathname: '/reset-password',
      publicPath: '/zh-hant/reset-password',
      search: '?token=FAKE-TOKEN-1&error=INVALID_TOKEN',
      alternates: null,
      siteLocales,
    }
    expect(languageHref({ ...reset, target: 'ko' })).toBe('/ko/reset-password?token=FAKE-TOKEN-1')
    expect(languageHref({ ...reset, target: 'zh-Hant' })).toBe(
      '/zh-hant/reset-password?token=FAKE-TOKEN-1',
    )
    const invite = {
      ...reset,
      pathname: '/accept-invitation',
      publicPath: '/zh-hant/accept-invitation',
      search: '?id=FAKE-ID-2&redirect=%2Fapp',
    }
    expect(languageHref({ ...invite, target: 'ko' })).toBe('/ko/accept-invitation?id=FAKE-ID-2')
    const login = {
      ...reset,
      pathname: '/login',
      publicPath: '/zh-hant/login',
      search: '?redirect=%2Faccept-invitation&id=FAKE-ID-2&error=x',
    }
    expect(languageHref({ ...login, target: 'ko' })).toBe('/ko/login?redirect=%2Faccept-invitation')
    const verify = {
      ...reset,
      pathname: '/verify-email',
      publicPath: '/zh-hant/verify-email',
      search: '?error=x',
    }
    expect(languageHref({ ...verify, target: 'ko' })).toBe('/ko/verify-email')
  })

  it('应用区与 404 没有语言版本：其他语言去语言首页，当前语言指向当前页（不带查询参数）', () => {
    const app = {
      locale: 'ko',
      pathname: '/app/personal',
      publicPath: '/app/personal',
      search: '?tab=reports',
      alternates: null,
      siteLocales,
    }
    expect(languageHref({ ...app, target: 'zh-Hant' })).toBe('/zh-hant')
    expect(languageHref({ ...app, target: 'ko' })).toBe('/app/personal')
    const missing = {
      locale: 'zh-Hant',
      pathname: '/no-such-page',
      publicPath: '/zh-hant/no-such-page',
      alternates: null,
      siteLocales,
    }
    expect(languageHref({ ...missing, target: 'zh-Hans' })).toBe('/zh-hans')
  })
})
