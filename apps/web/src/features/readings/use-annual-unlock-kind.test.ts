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
let latest: ReturnType<typeof useAnnualUnlockKind> = null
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

  it('西方站年度报告页只认本站类型：annual-west 与回退的 numerology-full', () => {
    window.history.replaceState(null, '', `/?unlock=${token('numerology-full')}`)
    expect(resumeAnnualKind('west')).toBe('numerology-full')
    expect(resumeAnnualKind()).toBeNull()
    window.history.replaceState(null, '', `/?unlock=${token('annual-west')}`)
    expect(resumeAnnualKind('west')).toBe('annual-west')
    window.history.replaceState(null, '', `/?unlock=${token('annual-east')}`)
    expect(resumeAnnualKind('west')).toBeNull()
  })

  it('没有令牌、令牌无法解析或类型不属于流年页时返回 null，等服务端判定', () => {
    expect(resumeAnnualKind()).toBeNull()
    window.history.replaceState(null, '', '/?unlock=garbage')
    expect(resumeAnnualKind()).toBeNull()
    window.history.replaceState(null, '', `/?unlock=${token('tarot-full')}`)
    expect(resumeAnnualKind()).toBeNull()
  })
})

describe('useAnnualUnlockKind：回跳固定令牌类型，普通访问用服务端判定', () => {
  it('普通访问：读取中为 null，服务端判定返回后用它；读取失败回退终身详批', async () => {
    const first = deferred()
    vi.mocked(getAnnualUnlockKind).mockReturnValueOnce(first.promise as never)
    mount()
    expect(latest).toBeNull()
    first.resolve('annual-east')
    await settle()
    expect(latest).toBe('annual-east')

    act(() => root.unmount())
    root = createRoot(container)
    vi.mocked(getAnnualUnlockKind).mockRejectedValueOnce(new Error('offline'))
    mount()
    await settle()
    expect(latest).toBe('bazi-full')
  })

  it('回跳：首次渲染即为令牌类型，不读服务端判定，之后一直不变', async () => {
    vi.mocked(getAnnualUnlockKind).mockClear()
    window.history.replaceState(null, '', `/?unlock=${token('annual-east')}`)
    mount()
    expect(latest).toBe('annual-east')
    await settle()
    expect(getAnnualUnlockKind).not.toHaveBeenCalled()
    // 卡片续接时会清掉地址里的令牌；之后重渲染仍保持令牌类型
    window.history.replaceState(null, '', '/')
    mount()
    expect(latest).toBe('annual-east')
  })
})
