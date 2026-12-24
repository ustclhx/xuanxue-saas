import { describe, expect, it } from 'vitest'
import { templateConfig } from '../../server/template-config.ts'
import { loginLocation, PAGE_LOCALE_HEADER, requestPageLocale } from './auth-locale.ts'

const EAST = 'https://ganjiday.com'
const WEST = 'https://arcanumber.com'

describe('loginLocation：服务端转登录页保留访客所在页面的语言与站点', () => {
  const at = (
    origin: string,
    pageLocale: string | null,
    {
      current = 'en',
      cookie,
      returnTo,
    }: { current?: string; cookie?: string; returnTo?: string } = {},
  ) =>
    loginLocation({
      requestUrl: `${origin}/_serverFn/x`,
      pageLocale,
      cookieLocale: cookie,
      currentLocale: current,
      returnTo,
      config: templateConfig,
    })
  it.each([
    [WEST, 'en', '/login'],
    [WEST, 'es', '/es/login'],
    // 东方站无前缀页面是英文页面，进英文登录页
    [EAST, 'en', '/login'],
    [EAST, 'zh-Hant', '/zh-hant/login'],
    [EAST, 'zh-Hans', '/zh-hans/login'],
    [EAST, 'ko', '/ko/login'],
    [EAST, 'ja', '/ja/login'],
  ])('%s 客户端跳转、所在页面语言 %s → %s（优先于语言 Cookie）', (origin, lang, expected) => {
    expect(at(origin, lang)).toBe(expected)
    expect(at(origin, lang, { cookie: origin === WEST ? 'es' : 'zh-Hans' })).toBe(expected)
  })
  it('页面语言不是本站登记的语言时不采用，看语言 Cookie，再按本站规则回退', () => {
    expect(at(EAST, 'zh-hans', { cookie: 'ko' })).toBe('/ko/login')
    expect(at(EAST, 'es', { cookie: 'ko' })).toBe('/ko/login')
    expect(at(EAST, 'es')).toBe('/zh-hant/login')
    expect(at(WEST, '', { current: 'es' })).toBe('/es/login')
    expect(at(WEST, 'ja')).toBe('/login')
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
  ])('没有页面语言时用本站有效的语言 Cookie：东方站 %s → %s', (cookie, expected) => {
    expect(at(EAST, null, { cookie })).toBe(expected)
  })
  it('页面语言与 Cookie 都没有时按本次请求的语言；东方站回退到英文时仍用繁中', () => {
    expect(at(EAST, null, { current: 'ko' })).toBe('/ko/login')
    expect(at(EAST, null)).toBe('/zh-hant/login')
    expect(at(WEST, null, { current: 'es' })).toBe('/es/login')
    expect(at(WEST, null, { cookie: 'ko' })).toBe('/login')
  })
  it('邮件等链接带的语言参数最优先，不属于本站的忽略', () => {
    const open = (url: string) =>
      loginLocation({
        requestUrl: url,
        pageLocale: null,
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
        cookieLocale: 'ko',
        currentLocale: 'ja',
        config: templateConfig,
      }),
    ).toBe('/ja/login')
  })
  it('保留回跳地址', () => {
    const back = `redirect=${encodeURIComponent('/account')}`
    expect(at(EAST, 'ko', { returnTo: '/account' })).toBe(`/ko/login?${back}`)
    expect(at(EAST, 'en', { returnTo: '/account' })).toBe(`/login?${back}`)
  })
  it('服务端渲染公开页本身时用该页的语言', () => {
    const page = (url: string, currentLocale: string) =>
      loginLocation({
        requestUrl: url,
        pageLocale: null,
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

it('后台页面的语言是后台界面语言，不当成访客语言', () => {
  const page = (referer?: string) =>
    requestPageLocale(new Headers({ [PAGE_LOCALE_HEADER]: 'en', ...(referer ? { referer } : {}) }))
  for (const path of ['/admin', '/admin/users']) expect(page(`${EAST}${path}`), path).toBeNull()
  for (const path of ['/', '/ko', '/administrator', '/app/u-1'])
    expect(page(`${EAST}${path}`), path).toBe('en')
  expect(page()).toBe('en')
  expect(page('about:client')).toBe('en')
})
