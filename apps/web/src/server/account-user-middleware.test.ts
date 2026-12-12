import { ACCOUNT_SWITCHED, ACCOUNT_USER_HEADER } from '@xuanxue/auth/account-user'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const status = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-start/server', () => ({ getRequest: vi.fn(), setResponseStatus: status }))
vi.mock('./runtime.ts', () => ({ getWebRuntime: vi.fn() }))
const { withAccountUser } = await import('./middleware.ts')
const { assertRequestAccountUser } = await import('./account-user.ts')

// 旧页面带着原账号的 id：与当前会话不一致时 409，不进入后面的空间解析与写入；不带时照旧
const run = async (accountUserId?: string) => {
  const next = vi.fn(async () => 'next')
  const server = withAccountUser.options.server as unknown as (input: object) => Promise<unknown>
  const result = server({
    next,
    data: { slug: 'u-a', accountUserId },
    context: { user: { id: 'a' } },
  })
  return { next, result }
}
beforeEach(() => status.mockClear())

it('换了账号时拒绝，错误码就是 message', async () => {
  const { next, result } = await run('b')
  await expect(result).rejects.toMatchObject({ message: ACCOUNT_SWITCHED, status: 409 })
  expect(status).toHaveBeenCalledWith(409)
  expect(next).not.toHaveBeenCalled()
})

it.each([['a'], [undefined]])('accountUserId 为 %s 时放行', async (id) => {
  const { next, result } = await run(id)
  await expect(result).resolves.toBe('next')
  expect(next).toHaveBeenCalledTimes(1)
})

describe('assertRequestAccountUser', () => {
  it('不带头、空值头或与当前会话一致时放行', () => {
    expect(() =>
      assertRequestAccountUser(new Request('https://app.test/api/readings'), 'user-a'),
    ).not.toThrow()
    expect(() =>
      assertRequestAccountUser(
        new Request('https://app.test/api/readings', {
          headers: { [ACCOUNT_USER_HEADER]: '' },
        }),
        'user-a',
      ),
    ).not.toThrow()
    expect(() =>
      assertRequestAccountUser(
        new Request('https://app.test/api/readings', {
          headers: { [ACCOUNT_USER_HEADER]: 'user-a' },
        }),
        'user-a',
      ),
    ).not.toThrow()
  })

  it('请求头账号与当前实时会话不一致时抛 409 ACCOUNT_SWITCHED', () => {
    const request = new Request('https://app.test/api/readings', {
      headers: { [ACCOUNT_USER_HEADER]: 'user-a' },
    })
    expect(() => assertRequestAccountUser(request, 'user-b')).toThrow(
      expect.objectContaining({ code: ACCOUNT_SWITCHED, status: 409 }),
    )
  })
})
