import { AppError } from '@xuanxue/shared'
import { describe, expect, it, vi } from 'vitest'
import { ADMIN_UNAVAILABLE } from '../features/admin/unavailable.ts'

vi.mock('@tanstack/react-start/server', () => ({
  defaultStreamHandler: async () =>
    new Response('<html></html>', {
      status: 500,
      headers: { 'content-type': 'text/html', 'cache-control': 'public, max-age=300' },
    }),
}))

const { renderPage } = await import('./render.ts')

function context(errors: unknown[]) {
  const matches = errors.map((error) => ({ status: 'error', error }))
  return { router: { stores: { matches: { get: () => matches } } } } as never
}

describe('SSR 状态码（server/render.ts）', () => {
  it('正文读不出的整页渲染返回 503 + no-store，并照常上报（审查 #460 P2）', async () => {
    const capture = vi.fn()
    const error = new AppError('CONTENT_UNAVAILABLE', 'Content temporarily unavailable', {
      status: 503,
    })
    const response = (await renderPage(context([error]), capture)) as Response
    expect(response.status).toBe(503)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('content-type')).toBe('text/html')
    expect(capture).toHaveBeenCalledWith(error)
  })

  it('错误包在 cause 里同样识别', async () => {
    const wrapped = new Error('loader failed', {
      cause: new AppError('CONTENT_UNAVAILABLE', 'x', { status: 503 }),
    })
    const response = (await renderPage(context([wrapped]), vi.fn())) as Response
    expect(response.status).toBe(503)
  })

  it('后台不可用仍是 503，不改显式设置的缓存头；其他错误不改状态码', async () => {
    const admin = (await renderPage(context([new Error(ADMIN_UNAVAILABLE)]), vi.fn())) as Response
    expect(admin.status).toBe(503)
    expect(admin.headers.get('cache-control')).toBe('public, max-age=300')
    const other = (await renderPage(context([new Error('boom')]), vi.fn())) as Response
    expect(other.status).toBe(500)
  })
})
