// @vitest-environment happy-dom
import { captureFirstTouch, encodeFirstTouch, FIRST_TOUCH_COOKIE } from '@xuanxue/shared/analytics'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AI_PROMPT_COPY } from './copy.ts'
import { AiPromptLoader } from './loader.tsx'

const page = vi.hoisted(() => ({ site: 'east', locale: 'zh-Hant' }))
vi.mock('../site/context.tsx', () => ({ useSiteId: () => page.site }))
vi.mock('../../paraglide/runtime.js', () => ({ getLocale: () => page.locale }))

const copy = AI_PROMPT_COPY['zh-Hant']
const touch = (source: string) => {
  const url = new URL(`https://ganjiday.com/zh-hant/ba-zi-calculator?utm_source=${source}`)
  // biome-ignore lint/suspicious/noDocumentCookie: 测试直接准备首触 Cookie
  document.cookie = `${FIRST_TOUCH_COOKIE}=${encodeFirstTouch(captureFirstTouch({ url }))}`
}

let root: Root
let container: HTMLElement
const fetchMock = vi.fn()
// Node 自带的 localStorage 在未提供存储文件时不可用，会遮住 happy-dom 的实现：用内存实现替换
const stored = new Map<string, string>()
const storage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => void stored.set(key, value),
  removeItem: (key: string) => void stored.delete(key),
}

/** 挂载并等按需加载的卡片到位 */
async function mount() {
  root = createRoot(container)
  await act(async () => root.render(<AiPromptLoader />))
  await act(async () => {
    await import('./card.tsx')
  })
}
const card = () => container.querySelector('[data-slot="ai-prompt"]')
const button = (label: string) =>
  [...container.querySelectorAll('button')].find((item) => item.textContent === label)
const status = () => container.querySelector('[role="status"]')?.textContent

async function type(text: string) {
  const field = container.querySelector('textarea') as HTMLTextAreaElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const send = () =>
  act(async () => {
    container
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  stored.clear()
  vi.stubGlobal('localStorage', storage)
  Object.assign(page, { site: 'east', locale: 'zh-Hant' })
  touch('chatgpt.com')
  container = document.createElement('div')
  document.body.replaceChildren(container)
})
afterEach(async () => {
  await act(async () => root?.unmount())
  vi.unstubAllGlobals()
})

describe('AI 引荐问询卡片', () => {
  it('服务端不输出；命中来源后出现，不抢焦点，不用标题元素，对录制遮蔽', async () => {
    expect(renderToString(<AiPromptLoader />)).toBe('')
    await mount()
    expect(card()?.getAttribute('data-clarity-mask')).toBe('true')
    expect(container.querySelector('label')?.textContent).toBe(copy.question)
    expect(container.querySelector('h1,h2,h3,h4,h5,h6')).toBeNull()
    expect(document.activeElement).toBe(document.body)
  })

  it('西方站、非 AI 来源、存储不可用时不出现', async () => {
    page.site = 'west'
    await mount()
    expect(card()).toBeNull()
    await act(async () => root.unmount())
    page.site = 'east'
    touch('google.com')
    await mount()
    expect(card()).toBeNull()
    await act(async () => root.unmount())
    touch('chatgpt.com')
    const blocked = vi.spyOn(storage, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    await mount()
    expect(card()).toBeNull()
    blocked.mockRestore()
  })

  it('关闭后收起，再次挂载也不出现', async () => {
    await mount()
    await act(async () => button(copy.close)?.click())
    expect(card()).toBeNull()
    await act(async () => root.unmount())
    await mount()
    expect(card()).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('空白不发送；失败保留文字且不算处理过；重试成功后致谢并记住', async () => {
    await mount()
    await type('  ')
    await send()
    expect(status()).toBe(copy.empty)
    expect(fetchMock).not.toHaveBeenCalled()

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 429 }))
    await type('我的八字')
    await send()
    expect(status()).toBe(copy.failed)
    expect(container.querySelector('textarea')?.value).toBe('我的八字')
    expect(stored.size).toBe(0)

    fetchMock.mockResolvedValueOnce(Response.json({ ok: true }))
    await act(async () => button(copy.submit)?.focus())
    await send()
    expect(status()).toBe(copy.thanks)
    expect(container.querySelector('textarea')).toBeNull()
    expect(document.activeElement).toBe(card())
    expect(stored.size).toBe(1)
    expect(JSON.parse(fetchMock.mock.calls[1]?.[1].body)).toEqual({
      prompt: '我的八字',
      locale: 'zh-Hant',
    })
  })

  it('浏览器当前开着 Do Not Track 或 Global Privacy Control 时不出现', async () => {
    for (const [key, value] of [
      ['doNotTrack', '1'],
      ['globalPrivacyControl', true],
    ] as const) {
      Object.defineProperty(navigator, key, { value, configurable: true })
      try {
        await mount()
        expect(card()).toBeNull()
        await act(async () => root.unmount())
      } finally {
        Reflect.deleteProperty(navigator, key)
      }
    }
    await mount()
    expect(card()).not.toBeNull()
  })

  it.each([
    ['响应 200', () => Response.json({ ok: true })],
    ['响应 500', () => new Response(null, { status: 500 })],
    ['断网', () => Promise.reject(new Error('offline'))],
  ])('发送途中关闭后，迟到的响应（%s）不再打开卡片，也不动焦点', async (_name, answer) => {
    let finish = (_: unknown) => {}
    fetchMock.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const outside = document.body.appendChild(document.createElement('button'))
    await mount()
    await type('我的八字')
    await send()
    await act(async () => button(copy.close)?.click())
    outside.focus()
    await act(async () => finish(answer()))
    expect(card()).toBeNull()
    expect(document.activeElement).toBe(outside)
  })

  it('等待期间焦点移到别处，成功后不拉回来；焦点还在卡片控件里才移到感谢区', async () => {
    for (const leaves of [true, false]) {
      stored.clear()
      let finish = (_: Response) => {}
      fetchMock.mockReturnValue(
        new Promise<Response>((resolve) => {
          finish = resolve
        }),
      )
      const outside = document.body.appendChild(document.createElement('button'))
      await mount()
      await type('我的八字')
      await act(async () => container.querySelector('textarea')?.focus())
      await send()
      if (leaves) outside.focus()
      await act(async () => finish(Response.json({ ok: true })))
      expect(status()).toBe(copy.thanks)
      expect(document.activeElement).toBe(leaves ? outside : card())
      await act(async () => root.unmount())
    }
  })

  it('发送途中连点只发一次', async () => {
    let finish = (_: Response) => {}
    fetchMock.mockReturnValue(
      new Promise<Response>((resolve) => {
        finish = resolve
      }),
    )
    await mount()
    await type('我的八字')
    await send()
    await send()
    expect(button(copy.submitting)?.getAttribute('aria-disabled')).toBe('true')
    expect(fetchMock).toHaveBeenCalledOnce()
    await act(async () => finish(Response.json({ ok: true })))
    expect(status()).toBe(copy.thanks)
  })
})
