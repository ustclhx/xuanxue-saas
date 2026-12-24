// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetSignedIn } from '../i18n/home-locale.ts'
import { getViewerSpaces } from '../workspace/viewer.functions.ts'
import { loadViewer, resetViewer, useViewer } from '../workspace/viewer-store.ts'
import { ToolForm } from './form.tsx'

vi.mock('../workspace/viewer.functions.ts', () => ({ getViewerSpaces: vi.fn() }))

let root: Root
let box: HTMLElement
let visits = 0
const reload = vi.fn()
const { dataset } = document.documentElement
const masked = () => 'checkingReturn' in dataset
/** 页头账号入口在账号确认之前不显示 */
const accountHidden = () => 'checkingAccount' in dataset

function Page() {
  const viewer = useViewer()
  return (
    <>
      <header>{viewer?.name}</header>
      <main>
        <ToolForm label="x" onSubmit={() => {}}>
          <input name="name" />
        </ToolForm>
      </main>
    </>
  )
}
const server = (userId: string | null) =>
  vi
    .mocked(getViewerSpaces)
    .mockImplementation(async () =>
      userId
        ? { signedIn: true as const, userId, name: `Name ${userId}`, spaces: [] }
        : { signedIn: false as const, name: '' as const, spaces: [] as [] },
    )
/** 打开页面并填写；`owner` 为 null 时是访客 */
async function filledBy(owner: string | null) {
  await open(owner)
  const input = box.querySelector('input') as HTMLInputElement
  await act(async () => void input.dispatchEvent(new Event('input', { bubbles: true })))
}
async function open(owner: string | null) {
  server(owner)
  await act(async () => root.render(<Page />))
  await act(async () => void (await loadViewer()))
}
const away = () => window.dispatchEvent(new Event('pagehide'))
const back = () =>
  act(async () => {
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await vi.advanceTimersByTimeAsync(10)
  })
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
/** 压住下一次查账号的答复，返回放行的函数 */
function holdAnswer() {
  let answer: (viewer: never) => void = () => {}
  vi.mocked(getViewerSpaces).mockReturnValue(new Promise((resolve) => (answer = resolve)) as never)
  return (userId: string) =>
    act(async () => answer({ signedIn: true, userId, name: `Name ${userId}`, spaces: [] } as never))
}
/** 站内换页：新增一条浏览记录，原来的页面卸掉，换上全新的一页 */
async function goInside(path: string) {
  window.history.pushState({ __TSR_key: path }, '', path)
  await act(async () => {
    root.unmount()
    root = createRoot(box)
    root.render(<Page />)
  })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  const local = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => local.set(key, value),
    removeItem: (key: string) => local.delete(key),
  })
  reload.mockReset()
  vi.spyOn(window.location, 'reload').mockImplementation(reload)
  resetViewer()
  // 真实的新页面从头记起；这里每条用例换一个地址
  window.history.replaceState(null, '', `/tool-${++visits}`)
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(() => {
  act(() => root.unmount())
  box.remove()
  delete dataset.checkingReturn
  delete dataset.checkingAccount
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('工具页填写后离开，再按返回键从浏览器缓存回来', () => {
  for (const [name, owner, meanwhile] of [
    ['甲填的，另一个标签页退出', 'user-a', () => forgetSignedIn()],
    ['甲填的，会话过期', 'user-a', () => server(null)],
    ['甲填的，换成乙', 'user-a', () => server('user-b')],
    ['访客填的，登录后又退出', null, () => forgetSignedIn()],
  ] as const)
    it(`${name}：离开就遮住，回来重新加载，地址里的结果去掉`, async () => {
      await filledBy(owner)
      window.history.replaceState(null, '', `${window.location.pathname}?a=1#r=abc`)
      away()
      expect(masked()).toBe(true)
      meanwhile()
      await back()
      expect(masked()).toBe(true)
      expect(reload).toHaveBeenCalledTimes(1)
      expect(window.location.search + window.location.hash).toBe('?a=1')
    })

  for (const [name, owner] of [
    ['同一账号', 'user-a'],
    ['访客', null],
  ] as const)
    it(`${name}：核对后照常显示，地址不变`, async () => {
      await filledBy(owner)
      window.history.replaceState(null, '', `${window.location.pathname}#r=abc`)
      away()
      await back()
      expect(masked()).toBe(false)
      expect(reload).not.toHaveBeenCalled()
      expect(window.location.hash).toBe('#r=abc')
    })

  it('账号填的不让浏览器自己填回控件，访客填的照旧', async () => {
    await filledBy(null)
    away()
    expect(box.querySelector('input')?.getAttribute('autocomplete')).toBeNull()
    await back()
    server('user-a')
    resetViewer()
    await act(async () => void (await loadViewer()))
    away()
    expect(box.querySelector('input')?.getAttribute('autocomplete')).toBe('off')
  })

  describe('没填过的页面：正文不遮，只遮页头的账号入口', () => {
    const name = () => box.querySelector('header')?.textContent
    const leaveSignedIn = async () => {
      await open('user-a')
      const menu = box.appendChild(document.createElement('details'))
      menu.dataset.dismiss = ''
      menu.open = true
      vi.mocked(getViewerSpaces).mockClear()
      away()
      expect(masked()).toBe(false)
      expect(accountHidden()).toBe(true)
      expect(menu.open).toBe(false)
    }

    it('同一账号：确认后才显示，只问一次', async () => {
      await leaveSignedIn()
      const answer = holdAnswer()
      await back()
      expect(accountHidden()).toBe(true)
      await answer('user-a')
      expect(accountHidden()).toBe(false)
      expect(name()).toBe('Name user-a')
      expect(getViewerSpaces).toHaveBeenCalledTimes(1)
    })

    it('换了账号但退出编号没变：直接显示新账号，中间不露出旧名字', async () => {
      await leaveSignedIn()
      const answer = holdAnswer()
      await back()
      expect(accountHidden()).toBe(true)
      await answer('user-b')
      expect(accountHidden()).toBe(false)
      expect(name()).toBe('Name user-b')
    })

    for (const [why, arrange] of [
      ['超过 3 秒没有答复', () => void holdAnswer()],
      ['查询失败', () => void vi.mocked(getViewerSpaces).mockRejectedValue(new Error('500'))],
      ['会话过期', () => void server(null)],
    ] as const)
      it(`${why}：不再显示旧名字，页面不重新加载`, async () => {
        await leaveSignedIn()
        arrange()
        await back()
        await wait(3_000)
        expect(accountHidden()).toBe(false)
        expect(name()).toBe('')
        expect(reload).not.toHaveBeenCalled()
      })

    it('退出过：立即是未登录的样子，不等答复', async () => {
      await leaveSignedIn()
      forgetSignedIn()
      holdAnswer()
      await back()
      expect(name()).toBe('')
      expect(accountHidden()).toBe(false)
    })

    describe('核对还没有答复就又离开，再回来一次', () => {
      /** 第一次核对的答复一直压着，到第二次回来之后才放行 */
      async function returnTwice(second: () => unknown) {
        await leaveSignedIn()
        const late = holdAnswer()
        await back()
        away()
        const answer = second()
        await back()
        return { late, answer }
      }

      it('旧答复晚到，这一次查询失败：不露出旧名字，也不一直遮着', async () => {
        let fail: (error: Error) => void = () => {}
        const { late } = await returnTwice(() =>
          vi
            .mocked(getViewerSpaces)
            .mockReturnValue(new Promise((_, reject) => (fail = reject)) as never),
        )
        await late('user-a')
        expect(accountHidden()).toBe(true)
        await act(async () => fail(new Error('500')))
        expect(accountHidden()).toBe(false)
        expect(name()).toBe('')
      })

      it('旧答复晚到，这一次超过 3 秒没有答复：同上', async () => {
        const { late } = await returnTwice(holdAnswer)
        await late('user-a')
        await wait(2_000)
        expect(accountHidden()).toBe(true)
        await wait(1_000)
        expect(accountHidden()).toBe(false)
        expect(name()).toBe('')
      })

      it('旧答复在这一次按没登录显示之后才到：旧名字不再出现', async () => {
        const { late } = await returnTwice(() =>
          vi.mocked(getViewerSpaces).mockRejectedValue(new Error('500')),
        )
        expect(accountHidden()).toBe(false)
        await late('user-a')
        expect(name()).toBe('')
      })

      for (const order of ['先到', '后到'])
        it(`旧答复${order}，这一次是乙：显示乙`, async () => {
          const { late, answer } = await returnTwice(holdAnswer)
          const current = answer as ReturnType<typeof holdAnswer>
          if (order === '先到') await late('user-a')
          expect(accountHidden()).toBe(true)
          await current('user-b')
          if (order === '后到') await late('user-a')
          expect(accountHidden()).toBe(false)
          expect(name()).toBe('Name user-b')
        })
    })

    it('第一次打开还没确认就离开，回来后旧答复才到：重新问，显示现在的账号', async () => {
      const late = holdAnswer()
      await act(async () => root.render(<Page />))
      away()
      await back()
      server('user-b')
      await late('user-a')
      expect(name()).toBe('Name user-b')
      expect(accountHidden()).toBe(false)
    })

    it('没登录的：不遮也不问', async () => {
      await open(null)
      vi.mocked(getViewerSpaces).mockClear()
      away()
      expect(accountHidden()).toBe(false)
      await back()
      expect(getViewerSpaces).not.toHaveBeenCalled()
    })
  })

  describe('核对还没有答复就用浏览器的前进后退换了页', () => {
    const next = () => `/next-${visits}#r=mine`

    it('新页面立即可用；迟到的「换了账号」不重新加载，也不动它的地址', async () => {
      await filledBy('user-a')
      away()
      const answer = holdAnswer()
      await back()
      expect(masked()).toBe(true)
      await goInside(next())
      expect(masked()).toBe(false)
      await answer('user-b')
      await wait(10_000)
      expect(reload).not.toHaveBeenCalled()
      expect(window.location.hash).toBe('#r=mine')
    })

    it('新页面还没换上来：先遮着，不动它的地址；换上来就显示', async () => {
      await filledBy('user-a')
      away()
      const answer = holdAnswer()
      await back()
      window.history.pushState({ __TSR_key: 'next' }, '', next())
      await answer('user-b')
      expect(masked()).toBe(true)
      expect(reload).not.toHaveBeenCalled()
      await goInside(next())
      expect(masked()).toBe(false)
      await wait(10_000)
      expect(reload).not.toHaveBeenCalled()
      expect(window.location.hash).toBe('#r=mine')
    })

    it('只跳了页内位置、内容还是原来的：不显示，重新加载', async () => {
      await filledBy('user-a')
      away()
      const answer = holdAnswer()
      await back()
      window.history.pushState({ __TSR_key: 'anchor' }, '', '#faq')
      await answer('user-b')
      await wait(3_000)
      expect(masked()).toBe(true)
      expect(reload).toHaveBeenCalledTimes(1)
    })
  })

  it('站内离开后又回到同一地址的全新空白页：不沿用先前的登记，不遮也不重新加载', async () => {
    await filledBy('user-a')
    await goInside(window.location.pathname)
    away()
    expect(masked()).toBe(false)
    forgetSignedIn()
    await back()
    expect(reload).not.toHaveBeenCalled()
  })

  describe('地址里的结果按来源区分', () => {
    /** 重新执行一次页面脚本，相当于整页打开这个地址 */
    async function openedFrom(referrer: string, hash: string) {
      vi.spyOn(document, 'referrer', 'get').mockReturnValue(referrer)
      window.history.replaceState(null, '', `${window.location.pathname}${hash}`)
      vi.resetModules()
      const { pageFilled } = await import('./return-check.ts')
      pageFilled({ owner: { status: 'signed_in', userId: 'user-a' } })
      return async () => {
        away()
        forgetSignedIn()
        await back()
        expect(reload).toHaveBeenCalled()
        return window.location.hash
      }
    }

    it('整页打开的分享链接：保留', async () => {
      expect(await (await openedFrom('https://example.com/', '#r=theirs'))()).toBe('#r=theirs')
    })

    it('打开分享链接后本页又写进自己的结果：去掉，只去这一项', async () => {
      const leaveAndReturn = await openedFrom('', '#r=theirs')
      window.history.replaceState(null, '', '#top&r=mine&x=1')
      expect(await leaveAndReturn()).toBe('#top&x=1')
    })

    it('从本站别的页面带过来的：去掉', async () => {
      expect(await (await openedFrom(`${window.location.origin}/n/3`, '#r=mine'))()).toBe('')
    })
  })
})
