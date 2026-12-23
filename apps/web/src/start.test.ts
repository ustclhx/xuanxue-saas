// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { authClient } from './features/auth/auth-client.ts'
import { reloadHeld } from './features/routing/chunk-reload.ts'
import { startInstance } from './start.ts'

afterEach(() => vi.unstubAllGlobals())

/** 网络替身：记下发出请求时是否已登记「不要自动刷新」 */
function network() {
  const held: boolean[] = []
  vi.stubGlobal('fetch', async () => {
    held.push(reloadHeld())
    return Response.json({})
  })
  return held
}

it('服务端函数的写请求等结果时不让自动刷新打断；读取不登记', async () => {
  const held = network()
  const send = (await startInstance.getOptions()).serverFns?.fetch
  await send?.('/_serverFn/x', { method: 'POST', headers: new Headers() })
  await send?.('/_serverFn/x', { method: 'GET', headers: new Headers() })
  expect(held).toEqual([true, false])
  expect(reloadHeld()).toBe(false)
})

it('登录、注册等认证请求等结果时不让自动刷新打断', async () => {
  const held = network()
  await authClient().signIn.email({ email: 'a@example.test', password: 'x' })
  expect(held).toEqual([true])
  expect(reloadHeld()).toBe(false)
})
