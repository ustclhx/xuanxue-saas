import { beforeEach, describe, expect, it, vi } from 'vitest'

const viewer = vi.hoisted(() => ({ getViewerSpaces: vi.fn() }))
vi.mock('./viewer.functions.ts', () => viewer)

const { invalidateViewer, loadViewer, peekViewerState, resetViewer, viewerSignedIn } = await import(
  './viewer-store.ts'
)

describe('loadViewer 读取失败时返回空、允许重读', () => {
  beforeEach(() => {
    resetViewer()
    viewer.getViewerSpaces.mockReset()
  })

  // 服务端函数遇到非框架格式的 500 响应时解析成 undefined：不能留下未捕获异常（页面报 reading 'signedIn'）
  it.each([
    ['请求失败', () => viewer.getViewerSpaces.mockRejectedValueOnce(new Error('500'))],
    ['解析成 undefined', () => viewer.getViewerSpaces.mockResolvedValueOnce(undefined)],
    ['返回报错体', () => viewer.getViewerSpaces.mockResolvedValueOnce({ error: { code: 'x' } })],
  ])('%s：返回 undefined，下次重新读取', async (_name, fail) => {
    fail()
    await expect(loadViewer()).resolves.toBeUndefined()
    expect(peekViewerState()).toEqual({ status: 'unknown' })
    const signedIn = { signedIn: true, userId: 'user-a', name: 'A', spaces: [] }
    viewer.getViewerSpaces.mockResolvedValueOnce(signedIn)
    await expect(loadViewer()).resolves.toEqual(signedIn)
    expect(peekViewerState()).toEqual({ status: 'signed_in', userId: 'user-a' })
    expect(viewer.getViewerSpaces).toHaveBeenCalledTimes(2)
  })

  it('peekViewerState 明确区分 unknown、guest 与 signed_in', async () => {
    expect(peekViewerState()).toEqual({ status: 'unknown' })

    viewer.getViewerSpaces.mockResolvedValueOnce({ signedIn: false, name: '', spaces: [] })
    await loadViewer()
    expect(peekViewerState()).toEqual({ status: 'guest' })

    resetViewer()
    expect(peekViewerState()).toEqual({ status: 'unknown' })

    viewer.getViewerSpaces.mockResolvedValueOnce({
      signedIn: true,
      userId: 'user-a',
      name: 'A',
      spaces: [{ id: 'org-a', name: 'Space A', slug: 'me', isPersonal: true }],
    })
    await loadViewer()
    // 必须返回真实的 userId，而不是个人空间的 organization.id
    expect(peekViewerState()).toEqual({ status: 'signed_in', userId: 'user-a' })
  })

  it('invalidateViewer：未登录缓存被清掉并允许下一页重读；已登录保留快照不闪退但仍重核', async () => {
    viewer.getViewerSpaces.mockResolvedValueOnce({ signedIn: false, name: '', spaces: [] })
    await loadViewer()
    expect(peekViewerState()).toEqual({ status: 'guest' })
    expect(viewer.getViewerSpaces).toHaveBeenCalledTimes(1)

    // 未失效前同页复用缓存，不发重复请求
    await loadViewer()
    expect(viewer.getViewerSpaces).toHaveBeenCalledTimes(1)

    // 跨路径导航使缓存失效：清掉访客态，下一页重新向服务端核对
    invalidateViewer()
    expect(peekViewerState()).toEqual({ status: 'unknown' })
    const signedIn = {
      signedIn: true as const,
      userId: 'user-a',
      name: 'Alice',
      spaces: [{ id: 'org-a', name: 'Space A', slug: 'u-a', isPersonal: true }],
    }
    viewer.getViewerSpaces.mockResolvedValueOnce(signedIn)
    await expect(loadViewer()).resolves.toEqual(signedIn)
    expect(peekViewerState()).toEqual({ status: 'signed_in', userId: 'user-a' })
    expect(viewer.getViewerSpaces).toHaveBeenCalledTimes(2)

    // 已登录时失效：保留当前快照（不闪现登录入口），但下次 loadViewer 会重新核对
    invalidateViewer()
    expect(peekViewerState()).toEqual({ status: 'signed_in', userId: 'user-a' })
    viewer.getViewerSpaces.mockResolvedValueOnce({ signedIn: false, name: '', spaces: [] })
    await loadViewer()
    expect(peekViewerState()).toEqual({ status: 'guest' })
    expect(viewerSignedIn).toBe(false)
    expect(viewer.getViewerSpaces).toHaveBeenCalledTimes(3)
  })

  it('过期在途请求晚于失效/重读返回时，不会把新登录态覆盖回旧的未登录态', async () => {
    let resolveStale: (v: unknown) => void = () => {}
    viewer.getViewerSpaces.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStale = resolve
      }),
    )
    const stalePromise = loadViewer()

    invalidateViewer()
    const signedIn = {
      signedIn: true as const,
      userId: 'user-a',
      name: 'Alice',
      spaces: [{ id: 'org-a', name: 'Space A', slug: 'u-a', isPersonal: true }],
    }
    viewer.getViewerSpaces.mockResolvedValueOnce(signedIn)
    await expect(loadViewer()).resolves.toEqual(signedIn)
    expect(peekViewerState()).toEqual({ status: 'signed_in', userId: 'user-a' })

    // 登录前发出的慢请求此时才返回未登录，必须被丢弃
    resolveStale({ signedIn: false, name: '', spaces: [] })
    await stalePromise
    expect(peekViewerState()).toEqual({ status: 'signed_in', userId: 'user-a' })
  })
})
