import { beforeEach, describe, expect, it, vi } from 'vitest'

const viewer = vi.hoisted(() => ({ getViewerSpaces: vi.fn() }))
vi.mock('./viewer.functions.ts', () => viewer)

const { loadViewer, resetViewer } = await import('./viewer-store.ts')

const SIGNED_OUT = { signedIn: false, name: '', spaces: [] }

describe('loadViewer 读取失败时按未登录处理', () => {
  beforeEach(() => {
    resetViewer()
    viewer.getViewerSpaces.mockReset()
  })

  // 服务端函数遇到非框架格式的 500 响应时解析成 undefined：不能留下未捕获异常（页面报 reading 'signedIn'）
  it.each([
    ['请求失败', () => viewer.getViewerSpaces.mockRejectedValueOnce(new Error('500'))],
    ['解析成 undefined', () => viewer.getViewerSpaces.mockResolvedValueOnce(undefined)],
    ['返回报错体', () => viewer.getViewerSpaces.mockResolvedValueOnce({ error: { code: 'x' } })],
  ])('%s：返回未登录，下次重新读取', async (_name, fail) => {
    fail()
    await expect(loadViewer()).resolves.toEqual(SIGNED_OUT)
    const signedIn = { signedIn: true, name: 'A', spaces: [] }
    viewer.getViewerSpaces.mockResolvedValueOnce(signedIn)
    await expect(loadViewer()).resolves.toEqual(signedIn)
    expect(viewer.getViewerSpaces).toHaveBeenCalledTimes(2)
  })
})
