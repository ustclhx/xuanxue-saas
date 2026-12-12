import { beforeEach, describe, expect, it, vi } from 'vitest'

const viewer = vi.hoisted(() => ({ getViewerSpaces: vi.fn() }))
vi.mock('./viewer.functions.ts', () => viewer)

const { loadViewer, peekViewerState, resetViewer } = await import('./viewer-store.ts')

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

  it('loadViewer 读到已登录时写入登录信号，读到未登录时清除登录信号，失败时不误清', async () => {
    const store = new Map<string, string>()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
    })
    try {
      const { SIGNED_IN_KEY } = await import('../i18n/home-locale.ts')
      viewer.getViewerSpaces.mockResolvedValueOnce({
        signedIn: true,
        userId: 'user-a',
        name: 'A',
        spaces: [],
      })
      await loadViewer()
      expect(store.has(SIGNED_IN_KEY)).toBe(true)

      resetViewer()
      viewer.getViewerSpaces.mockRejectedValueOnce(new Error('500'))
      await loadViewer()
      expect(store.has(SIGNED_IN_KEY)).toBe(true)

      viewer.getViewerSpaces.mockResolvedValueOnce({ signedIn: false, name: '', spaces: [] })
      await loadViewer()
      expect(store.has(SIGNED_IN_KEY)).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
