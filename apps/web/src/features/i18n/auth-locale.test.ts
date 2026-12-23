import { describe, expect, it } from 'vitest'
import { templateConfig } from '../../server/template-config.ts'
import { loginLocation } from './auth-locale.ts'

const EAST = 'https://ganjiday.com'
const WEST = 'https://arcanumber.com'

describe('loginLocation：服务端转登录页保留访客所在页面的语言与站点', () => {
  const at = (
    origin: string,
    page: string | null,
    currentLocale = 'en',
    returnTo?: string,
    pageLocale: string | null = null,
    cookieLocale: string | undefined = undefined,
  ) =>
    loginLocation({
      requestUrl: `${origin}/_serverFn/x`,
      pageLocale,
      referer: page,
      cookieLocale,
      currentLocale,
      returnTo,
      config: templateConfig,
    })
  it.each([
    [WEST, '/', '/login'],
    [WEST, '/es/tarot', '/es/login'],
    // 东方站无前缀页面是英文页面：英文首页、英文工具页进英文登录页
    [EAST, '/', '/login'],
    [EAST, '/bazi-calculator', '/login'],
    [EAST, '/pricing', '/login'],
    [EAST, '/zh-hant/八字排盤', '/zh-hant/login'],
    [EAST, '/zh-hans', '/zh-hans/login'],
    [EAST, '/ko', '/ko/login'],
    [EAST, '/ja', '/ja/login'],
  ])('%s 从 %s 跳转 → %s', (origin, page, expected) => {
    // 整页请求按 Referer 的语言前缀
    expect(at(origin, `${origin}${encodeURI(page)}`)).toBe(expected)
  })
  it('来源只有域名（首页或收紧了来源的带令牌页面）：先看语言记录，没有才进英文登录页', () => {
    expect(at(EAST, `${EAST}/`, 'en', undefined, null, 'ja')).toBe('/ja/login')
    expect(at(EAST, `${EAST}/`)).toBe('/login')
    expect(at(EAST, `${EAST}/ko`, 'en', undefined, null, 'ja')).toBe('/ko/login')
    // 带普通参数的首页是完整来源，看得出是英文首页
    expect(at(EAST, `${EAST}/?utm_source=x`, 'en', undefined, null, 'ja')).toBe('/login')
    expect(at(WEST, `${WEST}/`, 'en', undefined, null, 'es')).toBe('/es/login')
    expect(at(WEST, `${WEST}/?utm_source=x`, 'en', undefined, null, 'es')).toBe('/login')
  })
  it.each([
    [WEST, 'en', '/login'],
    [WEST, 'es', '/es/login'],
    [EAST, 'en', '/login'],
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
  it('访客在应用区（无语言前缀）、跨站或没有来源时按本次请求的语言回退；东方站回退到英文时仍用繁中', () => {
    expect(at(EAST, `${EAST}/app/personal`, 'ko')).toBe('/ko/login')
    expect(at(EAST, `${WEST}/es`, 'ko')).toBe('/ko/login')
    expect(at(EAST, null, 'en')).toBe('/zh-hant/login')
    expect(at(WEST, null, 'es')).toBe('/es/login')
  })
  it.each([
    ['en', '/login'],
    ['ko', '/ko/login'],
    ['ja', '/ja/login'],
    ['zh-Hans', '/zh-hans/login'],
    ['zh-Hant', '/zh-hant/login'],
    // 另一站的语言、不认识的值：照旧回退繁中
    ['es', '/zh-hant/login'],
    ['zh', '/zh-hant/login'],
  ])('来源判断不出时用本站有效的语言 Cookie：东方站 %s → %s', (cookie, expected) => {
    expect(at(EAST, null, 'en', undefined, null, cookie)).toBe(expected)
    expect(at(EAST, `${EAST}/app/personal`, 'en', undefined, null, cookie)).toBe(expected)
  })
  it('来源页的语言优先于 Cookie；西方站不变', () => {
    expect(at(EAST, `${EAST}/ko`, 'en', undefined, null, 'en')).toBe('/ko/login')
    expect(at(WEST, null, 'en', undefined, null, 'ko')).toBe('/login')
    expect(at(WEST, null, 'es', undefined, null, 'es')).toBe('/es/login')
  })
  it('邮件等链接带的语言参数最优先，不属于本站的忽略', () => {
    const open = (url: string) =>
      loginLocation({
        requestUrl: url,
        pageLocale: null,
        referer: null,
        cookieLocale: 'ko',
        currentLocale: 'en',
        config: templateConfig,
      })
    expect(open(`${EAST}/app/u/readings/r?lang=en`)).toBe('/login')
    expect(open(`${EAST}/app/u/readings/r?lang=ja`)).toBe('/ja/login')
    expect(open(`${EAST}/app/u/readings/r?lang=es`)).toBe('/ko/login')
    expect(open(`${EAST}/account?lang=en`)).toBe('/login')
    // 只认邮件进入的个人空间与账户页：后台、认证页带了也不理会，按语言记录
    expect(open(`${EAST}/admin?lang=en`)).toBe('/ko/login')
    expect(open(`${EAST}/admin/users?lang=en`)).toBe('/ko/login')
    // 公开的认证页按页面自己的语言，参数改不了
    expect(
      loginLocation({
        requestUrl: `${EAST}/ja/accept-invitation?id=x&lang=en`,
        pageLocale: null,
        referer: null,
        cookieLocale: 'ko',
        currentLocale: 'ja',
        config: templateConfig,
      }),
    ).toBe('/ja/login')
  })
  it('后台页面的语言是后台界面语言，不当成访客语言', () => {
    expect(at(EAST, `${EAST}/admin/users`, 'en', undefined, 'en')).toBe('/zh-hant/login')
    expect(at(EAST, `${EAST}/admin`, 'en', undefined, 'en', 'ko')).toBe('/ko/login')
  })
  it('保留回跳地址', () => {
    expect(at(EAST, `${EAST}/ko`, 'en', '/account')).toBe(
      `/ko/login?redirect=${encodeURIComponent('/account')}`,
    )
    expect(at(EAST, `${EAST}/`, 'en', '/account')).toBe(
      `/login?redirect=${encodeURIComponent('/account')}`,
    )
  })
  it('服务端渲染公开页本身时用该页的语言（没有 Referer 也一样）', () => {
    const page = (url: string, currentLocale: string) =>
      loginLocation({
        requestUrl: url,
        pageLocale: null,
        referer: null,
        cookieLocale: undefined,
        currentLocale,
        config: templateConfig,
      })
    expect(page(`${EAST}/bazi-calculator`, 'en')).toBe('/login')
    expect(page(`${EAST}/ko`, 'ko')).toBe('/ko/login')
    // 应用区与服务端函数请求的语言来自 Cookie 或默认值，不算访客所在页面
    expect(page(`${EAST}/app`, 'en')).toBe('/zh-hant/login')
    expect(page(`${EAST}/_serverFn/x`, 'en')).toBe('/zh-hant/login')
  })
})
