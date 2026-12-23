// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signOut } from '../auth/auth-client.ts'
import { getViewerSpaces } from '../workspace/viewer.functions.ts'
import { resetViewer } from '../workspace/viewer-store.ts'
import { recordByToken } from './unlock-records.ts'
import { endUnlockReturn, leaveForUnlock } from './unlock-return.ts'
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

  it('同一个令牌续用时指向最后一次填写的内容', () => {
    leave('Ada', { token: 'tok-1' })
    visit()
    leave('Grace', { token: 'tok-1' })
    expect(recordByToken('tok-1')?.input).toEqual({ name: 'Grace' })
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
        if (!refused) return
        expect(recordByToken('tok-1')).toBeNull()
        expect(window.location.search).toBe('')
        // 再刷新一次也不会改用令牌里的内容
        await open()
        expect(onShared).not.toHaveBeenCalled()
      })

  it('退出登录后按返回键：记录已随退出删除', async () => {
    const state = leave('Ada', { userId: 'user-a' })
    window.sessionStorage.setItem('xuanxue.unlock-checkout', '{}')
    await signOut()
    expect(window.sessionStorage).toHaveLength(0)
    signedInAs('user-a')
    visit(state)
    await open()
    expect(onNone).toHaveBeenCalledExactlyOnceWith(true)
  })

  describe('页面从浏览器缓存原样回来', () => {
    const reload = vi.fn()
    beforeEach(() => {
      reload.mockReset()
      vi.spyOn(window.location, 'reload').mockImplementation(reload)
    })
    const restored = () =>
      act(async () => {
        window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
      })
    const checking = () => 'checkingReturn' in document.documentElement.dataset
    afterEach(() => {
      delete document.documentElement.dataset.checkingReturn
    })

    it('同一账号：照常显示，不重新加载', async () => {
      leave('Ada', { userId: 'user-a' })
      signedInAs('user-a')
      await restored()
      expect(reload).not.toHaveBeenCalled()
      expect(checking()).toBe(false)
    })
    for (const [name, arrange] of [
      ['换了账号', () => signedInAs('user-b')],
      ['已在本标签页退出', () => signOut()],
    ] as const)
      it(`${name}：遮住正文并重新加载`, async () => {
        leave('Ada', { userId: 'user-a' })
        await arrange()
        await restored()
        expect(reload).toHaveBeenCalledTimes(1)
        expect(checking()).toBe(true)
        expect(window.sessionStorage).toHaveLength(0)
      })
  })
})
