import { describe, expect, it, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({
  WorkerEntrypoint: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}))
vi.mock('cf-workers-og', () => ({ ImageResponse: { create: vi.fn() } }))

const { default: ShareRenderer } = await import('../src/index.ts')

describe('渲染 Worker 入口', () => {
  it('fetch 一律返回 404 + no-store，不读请求、不渲染；render 仍是 RPC 方法', async () => {
    const worker = new ShareRenderer({} as never, {} as never)
    // fetch 不声明参数：签名上就拿不到请求
    expect(worker.fetch.length).toBe(0)
    const response = await worker.fetch()
    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.body).toBeNull()
    expect(typeof worker.render).toBe('function')
  })
})
