// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signOut } from '../auth/auth-client.ts'
import { forgetSignedIn } from '../i18n/home-locale.ts'
import { getViewerSpaces } from '../workspace/viewer.functions.ts'
import { loadViewer, peekViewerState, resetViewer } from '../workspace/viewer-store.ts'
import { endReveal, endUnlockReturn, leaveForUnlock, scrollToResult } from './unlock-return.ts'
import { useShareFragment } from './use-share-fragment.ts'

vi.mock('../workspace/viewer.functions.ts', () => ({ getViewerSpaces: vi.fn() }))
vi.mock('better-auth/client', () => ({
  createAuthClient: () => ({ signOut: async () => ({ data: {}, error: null }) }),
}))

const PATH = '/life-path-number'
const onShared = vi.fn()
const onNone = vi.fn()
let root: Root | null = null

function Probe() {
  useShareFragment(onShared, onNone)
  return null
}
/** 打开当前地址：等同整页重新加载后工具页挂载 */
async function open() {
  act(() => root?.unmount())
  onShared.mockClear()
  onNone.mockClear()
  resetViewer()
  root = createRoot(document.createElement('div'))
  await act(async () => root?.render(<Probe />))
}
const signedInAs = (userId: string | null) =>
  vi
    .mocked(getViewerSpaces)
    .mockResolvedValue(
      userId
        ? { signedIn: true, userId, name: '', spaces: [] }
        : { signedIn: false, name: '', spaces: [] },
    )
const visit = (state: unknown = null) => window.history.replaceState(state, '', PATH)
/** 填好资料后离开，返回这条浏览记录的 history.state */
function leave(
  name: string,
  { token = null as string | null, userId = null as string | null } = {},
) {
  leaveForUnlock({
    target: 'reading',
    kind: 'numerology-full',
    token,
    userId,
    share: { date: '1990-02-03' },
    input: { name },
  })
  const { state } = window.history
  endReturnOfPage()
  return state
}
/** 离开后页面卸载：模块里的状态随之消失，浏览记录与 sessionStorage 保留 */
function endReturnOfPage() {
  const { state } = window.history
  window.history.replaceState(null, '', window.location.href)
  endUnlockReturn()
  window.history.replaceState(state, '', window.location.href)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  window.sessionStorage.clear()
  visit()
  endUnlockReturn()
  signedInAs(null)
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('离开去登录 / 付款后回来（事项 391 复审）', () => {
  it('填写内容不写进地址与 history.state；按返回键回来恢复一次，随后记录与标识都删掉', async () => {
    const state = leave('Ada')
    expect(window.location.hash).toBe('')
    expect(JSON.stringify(state)).not.toMatch(/Ada|1990/)
    await open()
    expect(onShared).toHaveBeenCalledExactlyOnceWith({ date: '1990-02-03' }, { name: 'Ada' })
    expect(window.sessionStorage).toHaveLength(0)
    expect(JSON.stringify(window.history.state)).not.toContain('xuanxueUnlockReturn')
  })

  it('同一工具两次待办：各自的浏览记录与令牌只恢复各自的内容', async () => {
    const first = leave('Ada', { token: 'tok-1' })
    visit()
    leave('Grace', { token: 'tok-2' })
    visit(first)
    await open()
    expect(onShared).toHaveBeenCalledExactlyOnceWith(expect.anything(), { name: 'Ada' })
    window.history.replaceState(null, '', `${PATH}?unlock=tok-2&checkout=success`)
    await open()
    expect(onShared).toHaveBeenCalledExactlyOnceWith(expect.anything(), { name: 'Grace' })
  })

  it('发起时已登录：同一账号才恢复；账号确认前不填表', async () => {
    leave('Ada', { userId: 'user-a' })
    let confirm: (viewer: never) => void = () => {}
    vi.mocked(getViewerSpaces).mockReturnValue(new Promise((resolve) => (confirm = resolve)))
    await open()
    expect(onShared).not.toHaveBeenCalled()
    await act(async () =>
      confirm({ signedIn: true, userId: 'user-a', name: '', spaces: [] } as never),
    )
    expect(onShared).toHaveBeenCalledExactlyOnceWith(expect.anything(), { name: 'Ada' })
  })

  for (const [name, userId] of [
    ['同一账号', 'user-a'],
    ['换了账号', 'user-b'],
  ] as const)
    it(`账号还没确认就经站内链接去了首页（${name}）：迟到的答复不碰首页，再回来重新核对`, async () => {
      const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
      const { dataset } = document.documentElement
      visit({ __TSR_key: 'tool' })
      const state = leave('Ada', { userId: 'user-a' })
      let confirm: (viewer: never) => void = () => {}
      vi.mocked(getViewerSpaces).mockReturnValue(new Promise((resolve) => (confirm = resolve)))
      await open()
      // 站内链接：不重新加载，新增一条浏览记录
      window.history.pushState({ __TSR_key: 'home' }, '', '/?unlock=other')
      act(() => root?.unmount())
      await act(async () => confirm({ signedIn: true, userId, name: '', spaces: [] } as never))
      expect(window.location.search).toBe('?unlock=other')
      window.dispatchEvent(new Event('pagehide'))
      expect('checkingReturn' in dataset).toBe(false)
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
      expect(reload).not.toHaveBeenCalled()
      expect(onShared).not.toHaveBeenCalled()

      signedInAs(userId)
      visit(state)
      await open()
      expect(onShared).toHaveBeenCalledTimes(userId === 'user-a' ? 1 : 0)
      expect(onNone).toHaveBeenCalledTimes(userId === 'user-a' ? 0 : 1)
      reload.mockRestore()
    })

  describe('在另一个标签页退出（与本机时间、查询先后无关）', () => {
    beforeEach(() => {
      const local = new Map<string, string>()
      vi.stubGlobal('localStorage', {
        getItem: (key: string) => local.get(key) ?? null,
        setItem: (key: string, value: string) => local.set(key, value),
        removeItem: (key: string) => local.delete(key),
      })
    })
    const refused = () => {
      expect(onShared).not.toHaveBeenCalled()
      expect(onNone).toHaveBeenCalledExactlyOnceWith(true)
      expect(window.sessionStorage).toHaveLength(0)
    }

    for (const [name, shift] of [
      ['时间照常', 1_000],
      ['校时回拨', -60_000],
    ] as const)
      it(`访客存下记录后退出（${name}）：回来不恢复`, async () => {
        leave('Ada')
        vi.setSystemTime(Date.now() + shift)
        forgetSignedIn()
        await open()
        refused()
      })

    it('退出后校时回拨，再存的记录照常恢复', async () => {
      forgetSignedIn()
      vi.setSystemTime(Date.now() - 60_000)
      leave('Ada')
      await open()
      expect(onShared).toHaveBeenCalledTimes(1)
    })

    it('核对账号途中退出：迟到的「仍是同一账号」不作数', async () => {
      leave('Ada', { userId: 'user-a' })
      let confirm: (viewer: never) => void = () => {}
      vi.mocked(getViewerSpaces).mockReturnValue(new Promise((resolve) => (confirm = resolve)))
      await open()
      forgetSignedIn()
      await act(async () =>
        confirm({ signedIn: true, userId: 'user-a', name: '', spaces: [] } as never),
      )
      refused()
    })

    it('上线前存下、没有退出编号的记录：没退出过照常恢复', async () => {
      leave('Ada')
      const key = window.sessionStorage.key(0) ?? ''
      const { signOutMark: _, ...old } = JSON.parse(window.sessionStorage.getItem(key) ?? '{}')
      window.sessionStorage.setItem(key, JSON.stringify(old))
      await open()
      expect(onShared).toHaveBeenCalledTimes(1)
    })
  })

  describe('核对账号期间离开过，回来时不沿用同一页面里的旧答复', () => {
    type Answer = (userId: string) => Promise<void>
    /** 之后每次查询都等用例放行，按发出顺序返回 */
    const heldQueries = () => {
      const answers: Answer[] = []
      vi.mocked(getViewerSpaces)
        .mockReset()
        .mockImplementation(
          () =>
            new Promise((resolve) => {
              answers.push((userId) =>
                act(async () => resolve({ signedIn: true, userId, name: '', spaces: [] })),
              )
            }),
        )
      return answers
    }
    /** 站内跳转：只换挂载的页面，模块状态与账号缓存都保留 */
    const goHome = () => {
      act(() => root?.unmount())
      window.history.pushState({ __TSR_key: 'home' }, '', '/')
    }
    const goBack = async (state: unknown) => {
      visit(state)
      window.dispatchEvent(new PopStateEvent('popstate', { state }))
      root = createRoot(document.createElement('div'))
      await act(async () => root?.render(<Probe />))
    }
    const start = async () => {
      visit({ __TSR_key: 'tool' })
      const state = leave('Ada', { userId: 'user-a' })
      const answers = heldQueries()
      await open()
      goHome()
      return { state, answers }
    }

    for (const [name, userId] of [
      ['换了账号', 'user-b'],
      ['同一账号', 'user-a'],
    ] as const)
      it(`首个答复已丢弃，回来时${name}：再查一次，按新答复决定`, async () => {
        const { state, answers } = await start()
        await answers[0]?.('user-a')
        await goBack(state)
        expect(getViewerSpaces).toHaveBeenCalledTimes(2)
        expect(onShared).not.toHaveBeenCalled()
        // 重查期间页头仍是原来的登录状态
        expect(peekViewerState()).toEqual({ status: 'signed_in', userId: 'user-a' })
        await answers[1]?.(userId)
        expect(onShared).toHaveBeenCalledTimes(userId === 'user-a' ? 1 : 0)
        if (userId === 'user-b') expect(onNone).toHaveBeenCalledExactlyOnceWith(true)
        expect(window.sessionStorage).toHaveLength(0)
      })

    for (const order of ['先到', '后到'] as const)
      it(`首个答复还没到就回来了，它比新答复${order}：都不采用，也不留在页头`, async () => {
        const { state, answers } = await start()
        await goBack(state)
        expect(getViewerSpaces).toHaveBeenCalledTimes(2)
        if (order === '先到') await answers[0]?.('user-a')
        expect(onShared).not.toHaveBeenCalled()
        await answers[1]?.('user-b')
        if (order === '后到') await answers[0]?.('user-a')
        expect(onShared).not.toHaveBeenCalled()
        expect(onNone).toHaveBeenCalledExactlyOnceWith(true)
        expect(window.sessionStorage).toHaveLength(0)
        expect(peekViewerState()).toEqual({ status: 'signed_in', userId: 'user-b' })
        await expect(loadViewer()).resolves.toMatchObject({ userId: 'user-b' })
      })
  })

  describe('报告先显示、工具结果后算完', () => {
    const result = document.createElement('div')
    const scroll = vi.fn()
    beforeEach(async () => {
      scroll.mockReset()
      result.id = 'result'
      result.scrollIntoView = scroll
      document.body.appendChild(result)
      visit({ __TSR_key: 'tool' })
      leave('Ada')
      await open()
      // 解锁卡先带到位
      endReveal()
    })
    afterEach(() => {
      result.remove()
      delete document.documentElement.dataset.visitorMoved
    })

    it('15 秒内算完：照常带到结果区', () => {
      vi.advanceTimersByTime(14_000)
      scrollToResult()
      expect(scroll).toHaveBeenCalledTimes(1)
    })
    it('16 秒后才算完：不滚动；这份结果之后的重算照常滚动', () => {
      vi.advanceTimersByTime(16_000)
      scrollToResult()
      expect(scroll).not.toHaveBeenCalled()
      scrollToResult()
      expect(scroll).toHaveBeenCalledTimes(1)
    })
    it('访客已自己操作：不滚动', () => {
      window.dispatchEvent(new Event('wheel'))
      scrollToResult()
      expect(scroll).not.toHaveBeenCalled()
    })
    it('访客重新提交，或已去了别的页面：照常滚动', () => {
      vi.advanceTimersByTime(16_000)
      window.history.pushState({ __TSR_key: 'other' }, '', '/bazi')
      scrollToResult()
      expect(scroll).toHaveBeenCalledTimes(1)
      visit({ __TSR_key: 'tool' })
      endUnlockReturn()
      scrollToResult()
      expect(scroll).toHaveBeenCalledTimes(2)
    })
  })

  for (const [name, arrange] of [
    ['换了账号', () => signedInAs('user-b')],
    ['已退出', () => signedInAs(null)],
    ['账号读取失败', () => vi.mocked(getViewerSpaces).mockRejectedValue(new Error('offline'))],
    [
      '超过 30 分钟',
      () => {
        signedInAs('user-a')
        vi.advanceTimersByTime(30 * 60_000 + 1)
      },
    ],
    [
      '记录损坏',
      () => {
        signedInAs('user-a')
        const key = window.sessionStorage.key(0) ?? ''
        window.sessionStorage.setItem(key, '{"id":')
      },
    ],
  ] as const)
    for (const by of ['返回键', '回跳令牌'] as const)
      it(`${name}（${by}）：不带出任何内容，退回正常表单并删掉记录`, async () => {
        leave('Ada', { userId: 'user-a', token: 'tok-1' })
        if (by === '回跳令牌') window.history.replaceState(null, '', `${PATH}?unlock=tok-1`)
        arrange()
        // 损坏的记录读不出令牌，按别处打开的链接处理（没有填写内容可带出）
        const refused = !(name === '记录损坏' && by === '回跳令牌')
        await open()
        expect(onShared).not.toHaveBeenCalled()
        expect(onNone).toHaveBeenCalledExactlyOnceWith(refused)
        expect(window.sessionStorage).toHaveLength(0)
        if (!refused) return
        expect(window.location.search).toBe('')
        // 再刷新一次也不会改用令牌里的内容
        await open()
        expect(onShared).not.toHaveBeenCalled()
      })

  it('退出登录后按返回键：记录已随退出删除', async () => {
    const state = leave('Ada', { userId: 'user-a' })
    await signOut()
    expect(window.sessionStorage).toHaveLength(0)
    signedInAs('user-a')
    visit(state)
    await open()
    expect(onNone).toHaveBeenCalledExactlyOnceWith(true)
  })

  describe('页面从浏览器缓存原样回来', () => {
    const reload = vi.fn()
    const { dataset } = document.documentElement
    beforeEach(() => {
      reload.mockReset()
      vi.spyOn(window.location, 'reload').mockImplementation(reload)
    })
    afterEach(() => {
      delete dataset.checkingReturn
    })
    /** 离开后从缓存拿回：离开时就已遮住，回来必定重新加载；随后按重新加载打开 */
    const cachedReturn = async () => {
      const before = reload.mock.calls.length
      window.dispatchEvent(new Event('pagehide'))
      expect('checkingReturn' in dataset).toBe(true)
      await act(async () => {
        window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
      })
      expect('checkingReturn' in dataset).toBe(true)
      expect(reload).toHaveBeenCalledTimes(before + 1)
      delete dataset.checkingReturn
      await open()
    }

    for (const [name, arrange, restored] of [
      ['同一账号', () => {}, true],
      ['换了账号', () => signedInAs('user-b'), false],
      ['已退出', () => signOut(), false],
      ['超过 30 分钟', () => vi.advanceTimersByTime(30 * 60_000 + 1), false],
    ] as const)
      it(`连续两次，第二次${name}：每次都先遮住再重新加载，${restored ? '仍能恢复' : '第二次是空白表单'}`, async () => {
        signedInAs('user-a')
        leave('Ada', { userId: 'user-a' })
        await cachedReturn()
        expect(onShared).toHaveBeenCalledExactlyOnceWith(expect.anything(), { name: 'Ada' })
        leave('Ada', { userId: 'user-a' })
        await arrange()
        await cachedReturn()
        expect(onShared).toHaveBeenCalledTimes(restored ? 1 : 0)
        expect(window.sessionStorage).toHaveLength(0)
      })

    it('恢复后没有再去登录 / 付款就离开：回来同样重新加载，内容已用过，是空白表单', async () => {
      signedInAs('user-a')
      leave('Ada', { userId: 'user-a' })
      await open()
      expect(onShared).toHaveBeenCalledTimes(1)
      await cachedReturn()
      expect(onShared).not.toHaveBeenCalled()
    })

    it('离开与恢复过的表单不让浏览器自己存填写内容', async () => {
      const form = document.body.appendChild(document.createElement('form'))
      form.dataset.restoringLabel = ''
      const field = form.appendChild(document.createElement('input'))
      field.autocomplete = 'name'
      leave('Ada')
      expect(field.getAttribute('autocomplete')).toBe('off')
      field.autocomplete = 'name'
      await open()
      expect(form.getAttribute('autocomplete')).toBe('off')
      expect(field.getAttribute('autocomplete')).toBe('off')
      form.remove()
    })
  })
})
