// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SiteContext } from '../../site/context.tsx'
import { defaultBirthValues, toShareInput } from '../../tools/bazi/birth-form-state.ts'
import { writeFormMemory } from '../../tools/form-memory.ts'
import { shareUrl } from '../../tools/share.ts'
import { COPY } from './copy/zh-Hans.ts'
import { YearlyToolPage } from './page.tsx'

// 审查 #444 第 2 轮 B1：旧请求挂起时再次提交、离开页面或打开分享链接，旧线程立即终止，也不在页面补算。

vi.mock('../../../paraglide/runtime.js', async (original) => {
  const actual = await original<typeof import('../../../paraglide/runtime.js')>()
  return { ...actual, getLocale: () => 'zh-Hans' }
})
vi.mock('../../readings/use-annual-unlock-kind.ts', () => ({ useAnnualUnlockKind: () => null }))
vi.mock('../../profiles/profile-bar.tsx', () => ({ ProfileBar: () => null }))
vi.mock('../../analytics/track.ts', () => ({ trackEvent: vi.fn(), trackProductEvent: vi.fn() }))
vi.mock('../../workspace/viewer.functions.ts', () => ({
  getViewerSpaces: vi.fn(async () => ({ signedIn: false, name: '', spaces: [] })),
}))
const fallback = vi.hoisted(() => ({ calls: 0 }))
vi.mock('./compute.ts', async (original) => {
  const actual = await original<typeof import('./compute.ts')>()
  return {
    ...actual,
    computeYearly: (...args: Parameters<typeof actual.computeYearly>) => {
      fallback.calls += 1
      return actual.computeYearly(...args)
    },
  }
})

/** 收到计算请求后不回复的线程：模拟计算挂起 */
const workers: { posted: number; terminated: boolean }[] = []
class HangingWorker {
  readonly record = { posted: 0, terminated: false }
  onmessage?: unknown
  onerror?: unknown
  onmessageerror?: unknown
  constructor() {
    workers.push(this.record)
  }
  postMessage() {
    this.record.posted += 1
  }
  terminate() {
    this.record.terminated = true
  }
}

/** happy-dom 的窗口控制：设置地址、等待其排队的事件 */
const happyDOM = (
  window as unknown as {
    happyDOM: { setURL: (url: string) => void; waitUntilComplete: () => Promise<void> }
  }
).happyDOM

const values = {
  ...defaultBirthValues('zh-Hans'),
  year: '1992',
  month: '8',
  day: '18',
  time: '10:30',
}
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('Worker', HangingWorker)
  workers.length = 0
  fallback.calls = 0
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  container.remove()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const mount = () =>
  act(async () =>
    root.render(
      <SiteContext value="east">
        <YearlyToolPage locale="zh-Hans" copy={COPY} />
      </SiteContext>,
    ),
  )
const flush = () => act(() => vi.advanceTimersByTimeAsync(0))
const submit = () =>
  act(async () => {
    container.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true }))
    await vi.dynamicImportSettled()
  })
/** 等待线程入口加载并收到第 n 个请求 */
async function untilPosted(count: number) {
  await vi.waitFor(async () => {
    await flush()
    expect(workers.filter((worker) => worker.posted === 1)).toHaveLength(count)
  })
}

it('旧请求挂起后再次提交：旧线程立即终止，超时后也不补算', async () => {
  writeFormMemory(values, { owner: { status: 'guest' }, mark: '' })
  await mount()
  await submit()
  await untilPosted(1)
  await submit()
  await untilPosted(2)
  expect(workers.map((worker) => worker.terminated)).toEqual([true, false])
  act(() => root.unmount())
  expect(workers.map((worker) => worker.terminated)).toEqual([true, true])
  await act(() => vi.advanceTimersByTimeAsync(10_000))
  expect(fallback.calls).toBe(0)
})

it('分享链接触发的计算挂起时离开页面：线程立即终止，超时后也不补算', async () => {
  // 直接设置地址（打开分享链接），不派发 hashchange
  happyDOM.setURL(shareUrl('http://east.localhost/zh-hans/2027流年', toShareInput(values)))
  // 等设置地址派发的 hashchange 先过去，只留挂载时读取分享片段这一次计算
  await happyDOM.waitUntilComplete()
  await mount()
  await untilPosted(1)
  expect(workers[0]?.terminated).toBe(false)
  act(() => root.unmount())
  expect(workers[0]?.terminated).toBe(true)
  await act(() => vi.advanceTimersByTimeAsync(10_000))
  expect(fallback.calls).toBe(0)
})
