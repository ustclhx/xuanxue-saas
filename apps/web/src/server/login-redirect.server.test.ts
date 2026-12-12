import { redirect } from '@tanstack/react-router'
import { getRequest } from '@tanstack/react-start/server'
import { describe, expect, it, vi } from 'vitest'
import { isLoginRedirect } from '../features/auth/session-end.ts'
import { buyReturnTo, loginRedirect } from './login-redirect.server.ts'

vi.mock('@tanstack/react-start/server', () => ({ getRequest: vi.fn() }))

describe('buyReturnTo：定价页购买入口登录后回到 /app 继续结账', () => {
  it('按服务端函数参数构造回跳，只保留 buy 与 returnTo', () => {
    expect(buyReturnTo({ buy: 'pack-50', returnTo: '/tarot', x: 1 })).toBe(
      '/app?buy=pack-50&returnTo=%2Ftarot',
    )
    expect(buyReturnTo({ buy: 'pack-50' })).toBe('/app?buy=pack-50')
  })
  it('套餐 key 格式不符、没有 buy 或参数不是对象时不加回跳（与路由校验同一规则）', () => {
    expect(buyReturnTo({ buy: 'Bad Key!', returnTo: '/tarot' })).toBeUndefined()
    expect(buyReturnTo({ returnTo: '/tarot' })).toBeUndefined()
    expect(buyReturnTo(undefined)).toBeUndefined()
    expect(buyReturnTo('buy=pack-50')).toBeUndefined()
  })
  it('只认登录页的跳转', () => {
    expect(isLoginRedirect(redirect({ href: '/zh-hant/login', reloadDocument: true }))).toBe(true)
    expect(isLoginRedirect(redirect({ href: '/app/u-1/billing' }))).toBe(false)
    expect(isLoginRedirect(new Error('x'))).toBe(false)
  })
})

describe('loginRedirect 标出封禁', () => {
  it.each([
    ['https://arcanumber.com', 'es', '/es/login'],
    ['https://ganjiday.com', 'ko', '/ko/login'],
  ])('%s：封禁时地址带 USER_BANNED，与登录后回跳并存；会话失效不带', (origin, locale, path) => {
    vi.mocked(getRequest).mockReturnValue(
      new Request(`${origin}/_serverFn/x`, {
        method: 'POST',
        headers: { cookie: `PARAGLIDE_LOCALE=${locale}` },
      }),
    )
    const url = (to: ReturnType<typeof loginRedirect>) => new URL(to.options.href ?? '', origin)
    expect(url(loginRedirect()).pathname).toBe(path)
    expect(url(loginRedirect()).searchParams.get('error')).toBeNull()
    expect(url(loginRedirect(undefined, { banned: true })).searchParams.get('error')).toBe(
      'USER_BANNED',
    )
    const back = url(loginRedirect('/app/x/billing', { banned: true }))
    expect([
      back.pathname,
      back.searchParams.get('redirect'),
      back.searchParams.get('error'),
    ]).toEqual([path, '/app/x/billing', 'USER_BANNED'])
  })
})
