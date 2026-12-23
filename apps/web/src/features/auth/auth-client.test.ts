import { afterEach, expect, it, vi } from 'vitest'
import { authClient } from './auth-client.ts'

afterEach(() => vi.unstubAllGlobals())

// 登录、注册页带解锁回跳时页面来源只剩域名；注册的解锁归因（unlock-entry.server.ts）靠认证请求单独带完整来源
it('认证请求单独指定完整的同源来源', async () => {
  const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) => Response.json({}))
  vi.stubGlobal('fetch', fetch)
  await authClient().signIn.email({ email: 'a@example.test', password: 'fixture-password' })
  expect(fetch.mock.calls[0]?.[1]?.referrerPolicy).toBe('strict-origin-when-cross-origin')
})
