// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signOut } from '../../auth/auth-client.ts'
import { usePageAccount } from '../../auth/page-account.ts'
import { forgetSignedIn } from '../../i18n/home-locale.ts'
import { getViewerSpaces } from '../../workspace/viewer.functions.ts'
import { loadViewer, resetViewer, useViewer } from '../../workspace/viewer-store.ts'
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
  newDocument()
  await navigate()
  await act(async () => void (await loadViewer()))
}
let loads = 0
/** 旧页面卸载、开始一次新的页面加载 */
function newDocument() {
  act(() => root?.unmount())
  resetViewer()
  vi.spyOn(performance, 'timeOrigin', 'get').mockReturnValue(++loads)
  // 本页有没有填过按地址记（return-check.ts）：真实的新页面从头记起，这里换个地址
  window.history.replaceState(null, '', `/ja/x${loads}`)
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

describe('还不知道是谁时填的', () => {
  /** 页面打开了，账号一直没查到，访客先填了；返回放行答复的函数 */
  const typedBeforeAnswer = async () => {
    newDocument()
    const answer = heldServer()
    await navigate()
    await type('1988')
    return answer
  }

  for (const [name, fail] of [
    ['慢', () => {}],
    ['没有答复', () => vi.mocked(getViewerSpaces).mockRejectedValue(new Error('offline'))],
  ] as const)
    it(`账号查询${name}时填写，随后换成另一个账号：刷新后一刻也不带出，也不归给他`, async () => {
      await typedBeforeAnswer()
      fail()
      server('user-b')
      await openPage()
      expect(years.join('')).toBe('')
      expect(stored()).not.toContain('1988')
    })

  it('同一次页面加载里站内切换页面：仍带入', async () => {
    await typedBeforeAnswer()
    await navigate()
    expect(tool.values.year).toBe('1988')
  })

  for (const [name, first, next, kept] of [
    ['是访客，之后登录', null, 'user-a', '1988'],
    ['是甲，之后换成乙', 'user-a', 'user-b', ''],
    ['是甲，之后仍是甲', 'user-a', 'user-a', '1988'],
  ] as const)
    it(`第一个答复${name}：刷新后${kept ? '带入' : '空白'}`, async () => {
      const answer = await typedBeforeAnswer()
      void loadViewer()
      await answer(first)
      server(next)
      await openPage()
      expect(tool.values.year).toBe(kept)
    })

  it('第一个答复是甲，同一页面随后确认成乙，再接着改：仍不归给乙', async () => {
    const answer = await typedBeforeAnswer()
    void loadViewer()
    await answer('user-a')
    server('user-b')
    resetViewer()
    await act(async () => void (await loadViewer()))
    await type('1989')
    await openPage()
    expect(tool.values.year).toBe('')
  })
})

describe('退出与本机时间、查询先后无关', () => {
  it('校时回拨后在另一个标签页退出：之前填的仍作废', async () => {
    await filledBy(null)
    vi.setSystemTime(Date.now() - 86_400_000)
    forgetSignedIn()
    await openPage()
    expect(years.join('')).toBe('')
    expect(stored()).not.toContain('1988')
  })

  it('退出后校时回拨，再填的：照常保留', async () => {
    forgetSignedIn()
    vi.setSystemTime(Date.now() - 86_400_000)
    await filledBy(null)
    await openPage()
    expect(tool.values.year).toBe('1988')
  })

  for (const [name, before] of [
    ['刷新', newDocument],
    ['站内切换页面', () => {}],
  ] as const)
    it(`${name}后查询途中在另一个标签页退出：迟到的「仍是同一账号」不作数`, async () => {
      await filledBy('user-a')
      before()
      const answer = heldServer()
      await navigate()
      forgetSignedIn()
      await answer('user-a')
      expect(years.join('')).toBe('')
      expect(stored()).not.toContain('1988')
    })

  it('另一个标签页退出后，在仍开着的页面上接着改访客填的内容：刷新后不带出', async () => {
    await filledBy(null)
    forgetSignedIn()
    await type('1989')
    await openPage()
    expect(tool.values.year).toBe('')
  })
})

describe('在另一个标签页退出后新填的内容，不会被退出前的身份认领', () => {
  /** 本页重新问一次当前是谁（如页头），再切到另一个排盘页 */
  const confirmed = async (userId: string | null) => {
    server(userId)
    await act(async () => void (await loadViewer()))
    await navigate()
  }
  const ownerOf = () => JSON.parse(Object.values({ ...window.sessionStorage })[0] ?? '{}').owner

  it('查询未返回时退出并新填，旧答复随后才到，再确认为访客：旧内容没恢复，新草稿仍在且归访客', async () => {
    await filledBy('user-a')
    newDocument()
    const answer = heldServer()
    await navigate()
    forgetSignedIn()
    await type('1977')
    await answer('user-a')
    expect(years.join('')).not.toContain('1988')
    await confirmed(null)
    expect(tool.values.year).toBe('1977')
    expect(ownerOf()).toEqual({ status: 'guest' })
  })

  for (const [name, next, owner] of [
    ['访客', null, { status: 'guest' }],
    ['乙', 'user-b', { status: 'signed_in', userId: 'user-b' }],
  ] as const) {
    it(`已确认是甲后退出并新填，再确认为${name}：新草稿归${name}，甲的内容不出现`, async () => {
      await filledBy('user-a')
      forgetSignedIn()
      await navigate()
      await type('1977')
      await confirmed(next)
      expect(tool.values.year).toBe('1977')
      expect(years.join('')).not.toContain('1988')
      expect(ownerOf()).toEqual(owner)
    })

    it(`新填后打开仍带着甲的页面数据的帐户页，再确认为${name}：新草稿仍归${name}`, async () => {
      server('user-a')
      await openPage()
      forgetSignedIn()
      await type('1977')
      resetViewer()
      const answer = heldServer()
      const seed = viewerOf('user-a')
      function Account() {
        usePageAccount('user-a')
        useViewer(seed)
        return null
      }
      await act(async () => root?.render(<Account />))
      await answer(next)
      await navigate()
      if (next) await answer(next)
      expect(tool.values.year).toBe('1977')
      expect(ownerOf()).toEqual(owner)
    })
  }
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

  it('查询途中在另一个标签页退出：迟到的「仍是同一账号」不揭开，重新加载', async () => {
    await filledBy('user-a')
    away()
    const answer = heldServer()
    await back()
    forgetSignedIn()
    await answer('user-a')
    expect(masked()).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('离开时还不知道是谁填的：重新加载，不直接显示', async () => {
    newDocument()
    heldServer()
    await navigate()
    await type('1988')
    away()
    await back()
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
