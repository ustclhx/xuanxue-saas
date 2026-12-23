import { afterEach, expect, it, vi } from 'vitest'
import { logAuthApiError } from './auth-log.ts'

afterEach(() => vi.restoreAllMocks())

it('接口报错日志不含重置密码链接里的令牌，其他接口路径原样', () => {
  const lines: string[] = []
  vi.spyOn(console, 'error').mockImplementation((line) => void lines.push(String(line)))
  logAuthApiError(new Request('https://app.test/api/auth/reset-password/SECRET?callbackURL=%2F'))
  logAuthApiError(new Request('https://app.test/api/auth/sign-in/email'))
  expect(lines.map((line) => JSON.parse(line).path)).toEqual([
    '/api/auth/reset-password/:token',
    '/api/auth/sign-in/email',
  ])
})
