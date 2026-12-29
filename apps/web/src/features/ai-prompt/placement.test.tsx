// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '../../paraglide/messages.js'
import type { computeTojeong } from '../east-content/tojeong/compute.ts'
import { TojeongToolPage } from '../east-content/tojeong/tool-page.tsx'
import { GunghapPage } from '../tools/bazi/gunghap-page.tsx'
import { MingpanPage } from '../tools/bazi/mingpan-page.tsx'
import { encodeShareInput } from '../tools/share.ts'

// 问询只在工具真的算出结果后挂载：未提交、计算中、失败都不出
const engine = vi.hoisted(() => ({
  wait: Promise.resolve() as Promise<void>,
  /** 토정비결的排盘；解读加载用 wait */
  compute: Promise.resolve() as Promise<void>,
  /** 合盘下载排盘引擎 */
  load: Promise.resolve() as Promise<void>,
}))
vi.mock('./loader.tsx', () => ({ AiPromptLoader: () => <i data-testid="ai-prompt" /> }))
vi.mock('../../paraglide/runtime.js', async (original) => ({
  ...(await original<typeof import('../../paraglide/runtime.js')>()),
  getLocale: () => 'zh-Hant',
}))
vi.mock('../tools/reading-slots.tsx', () => ({ ReadingSlots: () => null }))
vi.mock('../tools/bazi/engine.ts', async (original) => {
  const actual = await original<typeof import('../tools/bazi/engine.ts')>()
  return {
    ...actual,
    loadBazi: async () => {
      await engine.load
      return actual.loadBazi()
    },
  }
})
vi.mock('../tools/bazi/common.tsx', async (original) => {
  const actual = await original<typeof import('../tools/bazi/common.tsx')>()
  return {
    ...actual,
    ReadingSlots: () => null,
    computeBaziChart: async (...args: Parameters<typeof actual.computeBaziChart>) => {
      await engine.wait
      return actual.computeBaziChart(...args)
    },
  }
})
vi.mock('../east-content/tojeong/compute.ts', async (original) => {
  const actual = await original<typeof import('../east-content/tojeong/compute.ts')>()
  return {
    ...actual,
    computeTojeong: async (...args: Parameters<typeof computeTojeong>) => {
      const { compute } = engine
      await compute
      return actual.computeTojeong(...args)
    },
  }
})
vi.mock('../east-content/tojeong/gwae.ts', async (original) => {
  const actual = await original<typeof import('../east-content/tojeong/gwae.ts')>()
  return {
    ...actual,
    loadGwae: async (...args: Parameters<typeof actual.loadGwae>) => {
      await engine.wait
      return actual.loadGwae(...args)
    },
  }
})

// 出卡最多等 10 秒，单条用例要留得更久，失败时才不会拖到下一条
vi.setConfig({ testTimeout: 30_000 })

const BAZI = `/#r=${encodeShareInput({ year: '1990', month: '5', day: '15', time: '10:30' })}`
const page = { heading: '토정비결', lede: '', html: '', faq: [], related: [] } as never
const CASES: [string, string, () => ReactNode, (root: Root) => Promise<void>][] = [
  [
    '八字类工具页',
    BAZI,
    () => <MingpanPage />,
    // 分享链接算完才换结果，「计算中」只在提交表单时出现
    async () => act(async () => container.querySelector('form')?.requestSubmit()),
  ],
  [
    '토정비결页',
    '/?gwae=463&year=2027',
    () => <TojeongToolPage page={page} />,
    async (current) => {
      window.history.replaceState(null, '', '/?gwae=111&year=2027')
      await act(async () => current.render(<TojeongToolPage key="again" page={page} />))
    },
  ],
]

let root: Root
let container: HTMLElement
const shown = () => container.querySelector('[data-testid="ai-prompt"]') !== null
const appears = () =>
  vi.waitFor(async () => {
    await settle()
    expect(shown()).toBe(true)
  }, 10_000)
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 50)))

beforeEach(() => {
  engine.wait = Promise.resolve()
  engine.compute = Promise.resolve()
  engine.load = Promise.resolve()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.replaceChildren(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

it.each(CASES)('%s：没有结果、计算中不出，成功后才出', async (_name, url, render, again) => {
  window.history.replaceState(null, '', '/')
  await act(async () => root.render(render()))
  await settle()
  expect(shown()).toBe(false)
  await act(async () => root.unmount())

  root = createRoot(container)
  engine.wait = Promise.resolve()
  window.history.replaceState(null, '', url)
  await act(async () => root.render(render()))
  await appears()

  // 再算一次：等待期间收起，算完再出
  let finish = () => {}
  engine.wait = new Promise<void>((resolve) => {
    finish = resolve
  })
  await again(root)
  await settle()
  // 确实在计算中：结果区已有加载提示
  expect(container.querySelector('#result')?.childElementCount).toBeGreaterThan(0)
  expect(shown()).toBe(false)
  finish()
  await appears()
})

it.each(CASES)('%s：计算失败不出', async (_name, url, render) => {
  engine.wait = Promise.reject(new Error('engine'))
  engine.wait.catch(() => {})
  window.history.replaceState(null, '', url)
  await act(async () => root.render(render()))
  await settle()
  expect(container.querySelector('#result [role="alert"]')).not.toBeNull()
  expect(shown()).toBe(false)
})

/** 手动放行的等待 */
function gate() {
  let open = () => {}
  const wait = new Promise<void>((resolve) => {
    open = resolve
  })
  return { wait, open }
}

it('八字类工具页：同一页里换成另一条分享链接，算完前收起；无效链接不影响现有结果', async () => {
  window.history.replaceState(null, '', BAZI)
  await act(async () => root.render(<MingpanPage />))
  await appears()
  const open = async (input: Record<string, string>) => {
    await act(async () => {
      window.location.hash = `r=${encodeShareInput(input)}`
    })
    await settle()
  }

  const slow = gate()
  engine.wait = slow.wait
  await open({ year: '1988', month: '12', day: '3', time: '08:00' })
  expect(shown()).toBe(false)
  slow.open()
  await appears()

  await open({ year: '1988', month: '13', day: '3', time: '08:00' })
  expect(shown()).toBe(true)

  // 还在算链接时改用表单提交：以表单这次为准
  engine.wait = new Promise(() => {})
  await open({ year: '1977', month: '7', day: '7', time: '07:00' })
  expect(shown()).toBe(false)
  engine.wait = Promise.resolve()
  await act(async () => container.querySelector('form')?.requestSubmit())
  await appears()
})

describe('토정비결页：同一页里连续提交', () => {
  const submit = async (year: string, month = '5', day = '15') => {
    for (const [name, value] of Object.entries({ year, month, day })) {
      const input = container.querySelector<HTMLInputElement>(`input[name="${name}"]`)
      if (!input) throw new Error(`没有输入框 ${name}`)
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await act(async () => container.querySelector('form')?.requestSubmit())
  }
  const number = () => container.querySelector('#result .text-title span, #result span.text-title')
  beforeEach(async () => {
    window.history.replaceState(null, '', '/')
    await act(async () => root.render(<TojeongToolPage page={page} />))
    await submit('1990')
    await appears()
  })

  it('第二次计算一开始就收起，算完且解读加载完才再出', async () => {
    const compute = gate()
    const reading = gate()
    engine.compute = compute.wait
    engine.wait = reading.wait
    await submit('1991')
    expect(shown()).toBe(false)
    compute.open()
    await settle()
    expect(container.querySelector('#result [aria-busy="true"]')).not.toBeNull()
    expect(shown()).toBe(false)
    reading.open()
    await appears()
  })

  it('同样的资料再算一次，等待时收起，算完再出', async () => {
    const compute = gate()
    engine.compute = compute.wait
    await submit('1990')
    expect(shown()).toBe(false)
    compute.open()
    await appears()
  })

  it('第二次填错或解读加载失败都不出，改好后再出', async () => {
    await submit('1990', '13')
    await settle()
    expect(shown()).toBe(false)

    engine.wait = Promise.reject(new Error('chunk'))
    engine.wait.catch(() => {})
    await submit('1991')
    await settle()
    expect(container.querySelector('#result [role="alert"]')).not.toBeNull()
    expect(shown()).toBe(false)

    // 换回第一次的资料：不能拿第一次留下的成功记录当这一次的
    const reading = gate()
    engine.wait = reading.wait
    await submit('1990')
    await settle()
    expect(shown()).toBe(false)
    reading.open()
    await appears()
  })

  it('先发的计算后返回：不盖掉后一次的结果，也不影响出卡', async () => {
    const first = gate()
    engine.compute = first.wait
    await submit('1991')
    engine.compute = Promise.resolve()
    await submit('1992')
    await appears()
    const latest = number()?.textContent
    first.open()
    await settle()
    expect(number()?.textContent).toBe(latest)
    expect(shown()).toBe(true)
  })

  it('先发的计算先返回、后一次还在算：不出', async () => {
    const [first, second] = [gate(), gate()]
    engine.compute = first.wait
    await submit('1991')
    engine.compute = second.wait
    await submit('1992')
    first.open()
    await settle()
    expect(shown()).toBe(false)
    second.open()
    await appears()
  })
})

describe('合盘页：已有结果时打开带两人资料的旧链接', () => {
  const SUMMARY = { compat: 2, score: 60, base: 60, items: '', scenario: 'general' }
  const legacy = (day: string) => {
    const person = { calendar: 'solar', gender: 'male', month: '2', day, time: '10:30' }
    const both = [
      ['a', { ...person, year: '1990' }],
      ['b', { ...person, year: '1991' }],
    ] as const
    return Object.fromEntries(
      both.flatMap(([side, values]) =>
        Object.entries(values).map(([key, value]) => [`${side}_${key}`, value]),
      ),
    )
  }
  const open = async (input: Record<string, string | number>) => {
    await act(async () => {
      window.location.hash = `r=${encodeShareInput(input)}`
    })
    await settle()
  }
  const charts = () => container.querySelectorAll('#result .grid').length
  /** 换下测试框架的监听，收集没人接住的报错 */
  const unhandled: unknown[] = []
  const collect = (error: unknown) => void unhandled.push(error)
  let listeners: NodeJS.UnhandledRejectionListener[] = []

  beforeEach(async () => {
    unhandled.length = 0
    listeners = process.listeners('unhandledRejection')
    process.removeAllListeners('unhandledRejection')
    process.on('unhandledRejection', collect)
    window.history.replaceState(null, '', `/#r=${encodeShareInput(SUMMARY)}`)
    await act(async () => root.render(<GunghapPage locale="ko" />))
    await appears()
  })
  afterEach(() => {
    process.removeListener('unhandledRejection', collect)
    for (const listener of listeners) process.on('unhandledRejection', listener)
  })

  it('引擎下载失败：原来的结果还在，卡片恢复，报错照旧往外抛', async () => {
    const before = container.querySelector('#result')?.innerHTML
    let fail = (_: Error) => {}
    engine.load = new Promise((_, reject) => {
      fail = reject
    })
    await open(legacy('15'))
    expect(shown()).toBe(false)
    const error = new Error('chunk')
    fail(error)
    await appears()
    expect(container.querySelector('#result')?.innerHTML).toBe(before)
    expect(unhandled).toEqual([error])
  })

  it('成功：算完前收起，算完再出', async () => {
    const slow = gate()
    engine.load = slow.wait
    const before = charts()
    await open(legacy('15'))
    expect(shown()).toBe(false)
    slow.open()
    await appears()
    expect(charts()).toBeGreaterThan(before)
    expect(unhandled).toEqual([])
  })

  it('资料无效（2 月 30 日）：原来的结果和卡片都恢复', async () => {
    const before = container.querySelector('#result')?.innerHTML
    const slow = gate()
    engine.load = slow.wait
    await open(legacy('30'))
    expect(shown()).toBe(false)
    slow.open()
    await appears()
    expect(container.querySelector('#result')?.innerHTML).toBe(before)
  })

  it('被新提交取代：旧请求成功或失败都不改动当前状态', async () => {
    // 先算出一份，表单里留下两人资料
    await open(legacy('15'))
    await appears()
    const submitted = container.querySelector('#result')?.textContent
    for (const [day, outcome] of [
      ['16', 'ok'],
      ['17', 'failed'],
    ] as const) {
      const old = gate()
      engine.load =
        outcome === 'ok' ? old.wait : old.wait.then(() => Promise.reject(new Error('old')))
      await open(legacy(day))
      expect(shown()).toBe(false)
      const latest = gate()
      engine.load = latest.wait
      await act(async () => container.querySelector('form')?.requestSubmit())
      old.open()
      await settle()
      // 新提交还在算
      expect(container.querySelector('#result')?.textContent).toBe(m.tools_result_loading())
      expect(shown()).toBe(false)
      latest.open()
      await appears()
      // 结果是表单提交的那份，不是旧链接里的
      expect(container.querySelector('#result')?.textContent).toBe(submitted)
    }
  })

  it('连开两条旧链接：先开的失败，不提前放出卡片', async () => {
    const old = gate()
    engine.load = old.wait.then(() => Promise.reject(new Error('old')))
    await open(legacy('15'))
    const latest = gate()
    engine.load = latest.wait
    await open(legacy('16'))
    old.open()
    await settle()
    expect(shown()).toBe(false)
    latest.open()
    await appears()
  })
})
