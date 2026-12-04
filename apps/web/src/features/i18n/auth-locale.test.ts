import { describe, expect, it } from 'vitest'
import { templateConfig } from '../../server/template-config.ts'
import { authLocaleRedirect, loginLocation } from './auth-locale.ts'

const EAST = 'https://ganjiday.com'
const WEST = 'https://arcanumber.com'

function visit(origin: string, path: string, headers: Record<string, string> = {}) {
  return new Request(`${origin}${path}`, { headers })
}

// 使用者 2026-11-20 网址规则：语言只由地址决定，不按浏览器语言或 Cookie 选择
describe('无前缀认证页的语言', () => {
  it('东方站无前缀认证页固定 302 到繁体中文的同一页面，与浏览器语言和 Cookie 无关', () => {
    for (const path of [
      '/login',
      '/register',
      '/forgot-password',
      '/reset-password',
      '/verify-email',
      '/accept-invitation',
    ])
      for (const headers of [
        {},
        { 'accept-language': 'ko-KR,ko;q=0.9' },
        { 'accept-language': 'zh-CN', cookie: 'locale-preference=zh-Hans' },
      ]) {
        const response = authLocaleRedirect(visit(EAST, `${path}?token=t`, headers), templateConfig)
        expect(response?.status).toBe(302)
        expect(response?.headers.get('location')).toBe(`/zh-hant${path}?token=t`)
        expect(response?.headers.get('vary')).toBeNull()
      }
    const head = authLocaleRedirect(
      new Request(`${EAST}/login`, { method: 'HEAD' }),
      templateConfig,
    )
    expect(head?.headers.get('location')).toBe('/zh-hant/login')
  })

  it('西方站无前缀认证页是英文页面，任何浏览器语言都不跳转', () => {
    for (const headers of [{}, { 'accept-language': 'ko-KR' }, { 'accept-language': 'zh-TW' }])
      expect(authLocaleRedirect(visit(WEST, '/login', headers), templateConfig)).toBeNull()
  })

  it('非认证页与非 GET/HEAD 请求不处理', () => {
    expect(authLocaleRedirect(visit(EAST, '/pricing'), templateConfig)).toBeNull()
    expect(
      authLocaleRedirect(new Request(`${EAST}/login`, { method: 'POST' }), templateConfig),
    ).toBeNull()
  })
})

describe('loginLocation：服务端转登录页保留访客所在页面的语言与站点', () => {
  const at = (
    origin: string,
    page: string | null,
    currentLocale = 'en',
    returnTo?: string,
    pageLocale: string | null = null,
  ) =>
    loginLocation({
      requestUrl: `${origin}/_serverFn/x`,
      pageLocale,
      referer: page,
      currentLocale,
      returnTo,
      config: templateConfig,
    })
  it.each([
    [WEST, '/', '/login'],
    [WEST, '/es/tarot', '/es/login'],
    [EAST, '/', '/zh-hant/login'],
    [EAST, '/zh-hant/八字排盤', '/zh-hant/login'],
    [EAST, '/zh-hans', '/zh-hans/login'],
    [EAST, '/ko', '/ko/login'],
    [EAST, '/ja', '/ja/login'],
  ])('%s 从 %s 跳转 → %s', (origin, page, expected) => {
    // 整页请求按 Referer 的语言前缀
    expect(at(origin, `${origin}${encodeURI(page)}`)).toBe(expected)
  })
  it.each([
    [WEST, 'en', '/login'],
    [WEST, 'es', '/es/login'],
    [EAST, 'en', '/zh-hant/login'],
    [EAST, 'zh-Hant', '/zh-hant/login'],
    [EAST, 'zh-Hans', '/zh-hans/login'],
    [EAST, 'ko', '/ko/login'],
    [EAST, 'ja', '/ja/login'],
  ])('%s 客户端跳转、所在页面语言 %s → %s（优先于 Referer）', (origin, lang, expected) => {
    expect(at(origin, `${origin}/app/personal`, 'en', undefined, lang)).toBe(expected)
  })
  it('页面语言请求头不是登记的语言时不采用', () => {
    expect(at(EAST, `${EAST}/ko`, 'en', undefined, 'zh-hans')).toBe('/ko/login')
    expect(at(WEST, null, 'es', undefined, '')).toBe('/es/login')
  })
  it('另一站的语言不采用：请求头或同源 Referer 带外站语言时继续回退，不先给出外站语言的登录页', () => {
    expect(at(EAST, `${EAST}/ko`, 'en', undefined, 'es')).toBe('/ko/login')
    expect(at(EAST, `${EAST}/es/tarot`, 'ko')).toBe('/ko/login')
    expect(at(EAST, null, 'es')).toBe('/zh-hant/login')
    expect(at(WEST, `${WEST}/ko`, 'en', undefined, 'ja')).toBe('/login')
    // 只比主机不够：协议不同的同主机地址不是同源
    expect(at(EAST, 'http://ganjiday.com/ja', 'ko')).toBe('/ko/login')
  })
  it('访客在应用区（无语言前缀）、跨站或没有来源时用本次请求的语言；东方站英文转繁中', () => {
    expect(at(EAST, `${EAST}/app/personal`, 'ko')).toBe('/ko/login')
    expect(at(EAST, `${WEST}/es`, 'ko')).toBe('/ko/login')
    expect(at(EAST, null, 'en')).toBe('/zh-hant/login')
    expect(at(WEST, null, 'es')).toBe('/es/login')
  })
  it('保留回跳地址', () => {
    expect(at(EAST, `${EAST}/ko`, 'en', '/account')).toBe(
      `/ko/login?redirect=${encodeURIComponent('/account')}`,
    )
    expect(at(EAST, `${EAST}/`, 'en', '/account')).toBe(
      `/zh-hant/login?redirect=${encodeURIComponent('/account')}`,
    )
  })
})
