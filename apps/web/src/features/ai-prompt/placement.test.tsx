// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TojeongToolPage } from '../east-content/tojeong/tool-page.tsx'
import { MingpanPage } from '../tools/bazi/mingpan-page.tsx'
import { encodeShareInput } from '../tools/share.ts'

// 问询只在工具真的算出结果后挂载：未提交、计算中、失败都不出
const engine = vi.hoisted(() => ({ wait: Promise.resolve() as Promise<void> }))
vi.mock('./loader.tsx', () => ({ AiPromptLoader: () => <i data-testid="ai-prompt" /> }))
vi.mock('../../paraglide/runtime.js', async (original) => ({
  ...(await original<typeof import('../../paraglide/runtime.js')>()),
  getLocale: () => 'zh-Hant',
}))
vi.mock('../tools/reading-slots.tsx', () => ({ ReadingSlots: () => null }))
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
