// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAnnualUnlockKind } from './annual-unlock.functions.ts'
import { resumeAnnualKind, useAnnualUnlockKind } from './use-annual-unlock-kind.ts'

vi.mock('./annual-unlock.functions.ts', () => ({ getAnnualUnlockKind: vi.fn() }))
vi.mock('../../paraglide/runtime.js', async (original) => {
  const actual = await original<typeof import('../../paraglide/runtime.js')>()
  return { ...actual, getLocale: () => 'zh-Hant' }
})

/** 只拼出令牌正文：peekUnlockToken 不验签，签名段随意 */
function token(kind: string) {
  const body = btoa(JSON.stringify({ v: 1, kind, share: {}, returnTo: '/yearly', exp: 1 }))
  return `${body.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}.sig`
}

/** 可由测试决定何时、以何结果返回的服务端判定 */
function deferred() {
  let resolve: (kind: string) => void = () => {}
  let reject: (error: Error) => void = () => {}
  const promise = new Promise<{ kind: string }>((ok, fail) => {
    resolve = (kind) => ok({ kind })
    reject = fail
  })
  return { promise, resolve, reject }
}

let container: HTMLDivElement
let root: Root
let latest: ReturnType<typeof useAnnualUnlockKind>
function Probe() {
  latest = useAnnualUnlockKind()
  return null
}
const mount = () => act(() => root.render(createElement(Probe)))
const settle = () => act(async () => {})

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

describe('流年页解锁类型：登录 / 支付回跳', () => {
  it('地址带 `?unlock=` 时直接取令牌里的详批类型，解锁卡首次渲染即可挂载', () => {
    window.history.replaceState(null, '', `/?unlock=${token('annual-east')}`)
    expect(resumeAnnualKind()).toBe('annual-east')
    window.history.replaceState(null, '', `/?unlock=${token('saju-full')}`)
    expect(resumeAnnualKind()).toBe('saju-full')
  })

  it('没有令牌、令牌无法解析或类型不属于流年页时返回 null，等服务端判定', () => {
    expect(resumeAnnualKind()).toBeNull()
    window.history.replaceState(null, '', '/?unlock=garbage')
    expect(resumeAnnualKind()).toBeNull()
    window.history.replaceState(null, '', `/?unlock=${token('tarot-full')}`)
    expect(resumeAnnualKind()).toBeNull()
  })
})

describe('useAnnualUnlockKind：回跳期间锁定类型', () => {
  it('普通访问：读取中为 null，服务端判定返回后用它；读取失败回退终身详批', async () => {
    const first = deferred()
    vi.mocked(getAnnualUnlockKind).mockReturnValueOnce(first.promise as never)
    mount()
    expect(latest.kind).toBeNull()
    first.resolve('annual-east')
    await settle()
    expect(latest.kind).toBe('annual-east')

    act(() => root.unmount())
    root = createRoot(container)
    vi.mocked(getAnnualUnlockKind).mockRejectedValueOnce(new Error('offline'))
    mount()
    await settle()
    expect(latest.kind).toBe('bazi-full')
  })

  it('判定在续接结束前返回：续接期间不改类型；没有生成（other）时再换成服务端判定', async () => {
    window.history.replaceState(null, '', `/?unlock=${token('annual-east')}`)
    const served = deferred()
    vi.mocked(getAnnualUnlockKind).mockReturnValueOnce(served.promise as never)
    mount()
    expect(latest.kind).toBe('annual-east')
    served.resolve('bazi-full')
    await settle()
    expect(latest.kind).toBe('annual-east')
    act(() => latest.onResumeEnd('other'))
    expect(latest.kind).toBe('bazi-full')
  })

  it('续接先结束、判定后到：先沿用令牌类型（卡片不卸载），判定返回后再换', async () => {
    window.history.replaceState(null, '', `/?unlock=${token('annual-east')}`)
    const served = deferred()
    vi.mocked(getAnnualUnlockKind).mockReturnValueOnce(served.promise as never)
    mount()
    act(() => latest.onResumeEnd('other'))
    expect(latest.kind).toBe('annual-east')
    served.resolve('bazi-full')
    await settle()
    expect(latest.kind).toBe('bazi-full')
  })

  it('续接已输出报告（report）：之后的判定无论先到后到都不改类型', async () => {
    window.history.replaceState(null, '', `/?unlock=${token('annual-east')}`)
    const served = deferred()
    vi.mocked(getAnnualUnlockKind).mockReturnValueOnce(served.promise as never)
    mount()
    act(() => latest.onResumeEnd('report'))
    served.resolve('bazi-full')
    await settle()
    expect(latest.kind).toBe('annual-east')
  })

  it('续接中判定读取失败：续接结束（other）后回退终身详批', async () => {
    window.history.replaceState(null, '', `/?unlock=${token('annual-east')}`)
    vi.mocked(getAnnualUnlockKind).mockRejectedValueOnce(new Error('offline'))
    mount()
    await settle()
    expect(latest.kind).toBe('annual-east')
    act(() => latest.onResumeEnd('other'))
    expect(latest.kind).toBe('bazi-full')
  })
})
