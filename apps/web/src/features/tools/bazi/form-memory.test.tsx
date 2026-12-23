// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signOut } from '../../auth/auth-client.ts'
import { forgetSignedIn } from '../../i18n/home-locale.ts'
import { getViewerSpaces } from '../../workspace/viewer.functions.ts'
import { loadViewer, resetViewer } from '../../workspace/viewer-store.ts'
import { useBirthTool } from './use-birth-tool.ts'

vi.mock('../../workspace/viewer.functions.ts', () => ({ getViewerSpaces: vi.fn() }))
vi.mock('better-auth/client', () => ({
  createAuthClient: () => ({ signOut: async () => ({ data: {}, error: null }) }),
}))

type Tool = ReturnType<typeof useBirthTool<string>>
const compute = async () => 'chart'
let root: Root | null = null
let tool: Tool
const years: string[] = []
function Page() {
  tool = useBirthTool({ locale: 'ja', compute })
  years.push(tool.values.year)
  return null
}

const viewerOf = (userId: string | null) =>
  userId
    ? { signedIn: true as const, userId, name: '', spaces: [] }
    : { signedIn: false as const, name: '' as const, spaces: [] as [] }
/** 服务端此刻认定的登录状态；null 为未登录（没登录、已退出、会话过期） */
const server = (userId: string | null) =>
  vi.mocked(getViewerSpaces).mockImplementation(async () => viewerOf(userId))
/** 之后的查询由用例放行 */
const heldServer = () => {
  let answer: (userId: string | null) => Promise<void> = async () => {}
  vi.mocked(getViewerSpaces).mockImplementation(
    () =>
      new Promise((resolve) => {
        answer = (userId) => act(async () => resolve(viewerOf(userId)))
      }),
  )
  return (userId: string | null) => answer(userId)
}

/** 站内切到另一个排盘页：模块状态与账号缓存都保留 */
async function navigate() {
  act(() => root?.unmount())
  years.length = 0
  root = createRoot(document.createElement('div'))
  await act(async () => root?.render(<Page />))
}
/** 整页打开（刷新、换语言、登录回来）；页头随后读一次账号 */
async function openPage() {
  act(() => root?.unmount())
  resetViewer()
  await navigate()
  await act(async () => void (await loadViewer()))
}
async function type(year: string) {
  const data = new FormData()
  for (const [key, value] of Object.entries({ ...tool.values, year, month: '4', day: '23' }))
    if (typeof value === 'string') data.set(key, value)
  await act(async () => tool.onChange(data))
}
const stored = () => JSON.stringify({ ...window.sessionStorage })
const filledBy = async (userId: string | null) => {
  server(userId)
  await openPage()
  await type('1988')
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 24) })
  window.sessionStorage.clear()
  // Node 自带的 localStorage 在未提供存储文件时不可用，会遮住 happy-dom 的实现：用内存实现替换
  const local = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => local.set(key, value),
    removeItem: (key: string) => local.delete(key),
  })
  window.history.replaceState(null, '', '/ja/x')
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('排盘表单记住的资料属于填写时的账号', () => {
  it('访客填了再登录：保留并归入该账号；退出后清掉', async () => {
    await filledBy(null)
    vi.advanceTimersByTime(1_000)
    server('user-a')
    await openPage()
    expect(tool.values.year).toBe('1988')
    await signOut()
    expect(stored()).not.toContain('1988')
    server(null)
    await openPage()
    expect(tool.values.year).toBe('')
  })

  it('访客填了再登录，之后会话过期：不带出', async () => {
    await filledBy(null)
    server('user-a')
    await openPage()
    server(null)
    await openPage()
    expect(tool.values.year).toBe('')
    expect(stored()).not.toContain('1988')
  })

  for (const [name, next] of [
    ['会话过期', null],
    ['换了账号', 'user-b'],
  ] as const)
    for (const [how, go] of [
      ['刷新', openPage],
      ['站内切换页面', navigate],
    ] as const)
      it(`${name}后${how}：一刻也不带出，并删掉`, async () => {
        await filledBy('user-a')
        server(next)
        await go()
        expect(years.join('')).toBe('')
        expect(stored()).not.toContain('1988')
      })

  for (const [name, owner] of [
    ['账号填的', 'user-a'],
    ['访客填的', null],
  ] as const)
    it(`在另一个标签页退出后（${name}）：本标签页刷新不带出，查不到账号时也一样`, async () => {
      await filledBy(owner)
      vi.advanceTimersByTime(1_000)
      forgetSignedIn()
      vi.mocked(getViewerSpaces).mockRejectedValue(new Error('offline'))
      await openPage()
      expect(years.join('')).toBe('')
      expect(stored()).not.toContain('1988')
    })

  for (const [name, go] of [
    ['刷新、换语言', openPage],
    ['站内切换页面', navigate],
  ] as const)
    it(`同一账号${name}：确认账号后带入，确认前是空白表单`, async () => {
      await filledBy('user-a')
      const answer = heldServer()
      const going = go()
      await vi.waitFor(() => expect(years.length).toBeGreaterThan(0))
      expect(years.join('')).toBe('')
      await answer('user-a')
      await going
      expect(tool.values).toMatchObject({ year: '1988', month: '4', day: '23' })
    })

  it('访客切换页面：立即带入，不等账号查询', async () => {
    await filledBy(null)
    heldServer()
    await navigate()
    expect(tool.values.year).toBe('1988')
  })

  it('账号查询失败：表单空白可用，资料不删，下次查到同一账号再带入', async () => {
    await filledBy('user-a')
    vi.mocked(getViewerSpaces).mockRejectedValue(new Error('offline'))
    await openPage()
    expect(tool.values.year).toBe('')
    server('user-a')
    await openPage()
    expect(tool.values.year).toBe('1988')
  })

  it('账号查询慢，访客已开始填：晚到的旧资料不覆盖', async () => {
    await filledBy('user-a')
    const answer = heldServer()
    await navigate()
    await type('2001')
    await answer('user-a')
    expect(tool.values.year).toBe('2001')
  })

  it('页面上是前一个账号的资料时换了账号，再接着改：仍不归入新账号', async () => {
    await filledBy('user-a')
    server('user-b')
    resetViewer()
    await act(async () => void (await loadViewer()))
    await type('1989')
    await openPage()
    expect(tool.values.year).toBe('')
  })
})

describe('整页从浏览器缓存原样回来', () => {
  const { dataset } = document.documentElement
  const reload = vi.fn()
  beforeEach(() => {
    reload.mockReset()
    vi.spyOn(window.location, 'reload').mockImplementation(reload)
  })
  afterEach(() => {
    delete dataset.checkingReturn
  })
  const masked = () => 'checkingReturn' in dataset
  const away = () => window.dispatchEvent(new Event('pagehide'))
  const back = () =>
    act(async () => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    })

  it('同一账号：先遮住，确认后原样显示，不重新加载', async () => {
    await filledBy('user-a')
    away()
    const answer = heldServer()
    await back()
    expect(masked()).toBe(true)
    await answer('user-a')
    expect(masked()).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })

  it('访客：立即显示，不查账号', async () => {
    await filledBy(null)
    away()
    vi.mocked(getViewerSpaces).mockClear()
    await back()
    expect(masked()).toBe(false)
    expect(reload).not.toHaveBeenCalled()
    expect(getViewerSpaces).not.toHaveBeenCalled()
  })

  for (const [name, arrange] of [
    ['换了账号', () => server('user-b')],
    ['会话过期', () => server(null)],
    ['已退出', () => signOut()],
    ['在另一个标签页退出', () => forgetSignedIn()],
    ['账号迟迟查不到', () => heldServer()],
  ] as const)
    it(`${name}：一直遮着并重新加载`, async () => {
      await filledBy('user-a')
      away()
      vi.advanceTimersByTime(1_000)
      await arrange()
      await back()
      await act(() => vi.advanceTimersByTimeAsync(3_000))
      expect(masked()).toBe(true)
      expect(reload).toHaveBeenCalledTimes(1)
    })

  it('没填过的页面不遮', async () => {
    server('user-a')
    await openPage()
    away()
    expect(masked()).toBe(false)
  })
})
