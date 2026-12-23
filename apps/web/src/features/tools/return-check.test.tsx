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

  it('没填过的页面：不遮，页头立即去掉已退出账号的名字；没退出时只重新问一次', async () => {
    await open('user-a')
    const name = () => box.querySelector('header')?.textContent
    vi.mocked(getViewerSpaces).mockClear()
    away()
    expect(masked()).toBe(false)
    await back()
    expect(name()).toBe('Name user-a')
    expect(getViewerSpaces).toHaveBeenCalledTimes(1)
    away()
    forgetSignedIn()
    vi.mocked(getViewerSpaces).mockReturnValue(new Promise(() => {}) as never)
    await back()
    expect(name()).toBe('')
    expect(reload).not.toHaveBeenCalled()
  })
})
