import { redirect } from '@tanstack/react-router'
import { describe, expect, it } from 'vitest'
import { buyReturnTo, isLoginRedirect } from './login-redirect.server.ts'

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
