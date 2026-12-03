import { describe, expect, it } from 'vitest'
import { buyReturnTo } from './login-redirect.server.ts'

const ORIGIN = 'https://arcanumber.com'
const serverFn = (referer: string | null) =>
  new Request(`${ORIGIN}/_serverFn/abc`, {
    headers: { 'x-tsr-serverFn': 'true', ...(referer ? { referer } : {}) },
  })

describe('buyReturnTo：定价页购买入口登录后回到 /app 继续结账', () => {
  it('客户端跳转（服务端函数请求）按 Referer：保留 buy 与 returnTo，丢掉其他参数', () => {
    expect(buyReturnTo(serverFn(`${ORIGIN}/app?buy=pack-50&returnTo=%2Ftarot&x=1`))).toBe(
      '/app?buy=pack-50&returnTo=%2Ftarot',
    )
    expect(buyReturnTo(serverFn(`${ORIGIN}/app?buy=pack-50`))).toBe('/app?buy=pack-50')
  })
  it('整页打开按本次请求的地址', () => {
    expect(buyReturnTo(new Request(`${ORIGIN}/app?buy=pack-50`))).toBe('/app?buy=pack-50')
  })
  it('不是购买入口、跨站或没有来源时不加回跳', () => {
    expect(buyReturnTo(serverFn(`${ORIGIN}/app?returnTo=%2Ftarot`))).toBeUndefined()
    expect(buyReturnTo(serverFn(`${ORIGIN}/app/personal?buy=pack-50`))).toBeUndefined()
    expect(buyReturnTo(serverFn('https://ganjiday.com/app?buy=pack-50'))).toBeUndefined()
    expect(buyReturnTo(serverFn(null))).toBeUndefined()
    expect(buyReturnTo(new Request(`${ORIGIN}/_serverFn/abc`))).toBeUndefined()
  })
})
