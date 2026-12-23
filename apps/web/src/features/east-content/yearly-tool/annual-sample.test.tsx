// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { trackEvent } from '../../analytics/track.ts'
import FIXTURE from './__fixtures__/annual-east.sample.ts'
import {
  AnnualSample,
  annualSampleLoader,
  splitLeadingQuote,
  useSampleOpen,
} from './annual-sample.tsx'
import { COPY as HANT } from './copy/zh-Hant.ts'

vi.mock('../../analytics/track.ts', () => ({ trackEvent: vi.fn() }))

// annual-report-2027 tasks 3.5：示例报告按需加载并沿用报告的白名单 Markdown 渲染；正文用测试夹具，
// 真实示例文件由协调者另行提交（2.4）

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const button = () => container.querySelector('button') as HTMLButtonElement
/** 访客亲自点按：浏览器给出可信事件；脚本调用 click() 的不是 */
const visitorClick = () => {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'isTrusted', { value: true })
  button().dispatchEvent(event)
}
/** 正文与渲染器都是动态加载：等到加载结束（出现报告或失败提示） */
const settled = () =>
  vi.waitFor(async () => {
    await act(async () => {})
    expect(container.querySelector('section, [role="alert"]')).not.toBeNull()
  })

describe('年度详批示例报告', () => {
  it('点开前不加载正文；点开后显示虚构样例说明与渲染后的报告，可收起再展开而不重复加载', async () => {
    const load = vi.fn(async () => FIXTURE)
    act(() => root.render(<AnnualSample load={load} copy={HANT.sample} onOpen={() => {}} />))
    expect(load).not.toHaveBeenCalled()
    expect(button().textContent).toBe(HANT.sample.show)
    expect(button().getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('h2')).toBeNull()

    act(() => button().click())
    await settled()
    expect(load).toHaveBeenCalledTimes(1)
    expect(button().getAttribute('aria-expanded')).toBe('true')
    expect(button().textContent).toBe(HANT.sample.hide)
    const notice = container.querySelector('[data-testid="annual-sample-notice"]')
    // 夹具正文没有开头的免责声明：说明块只有示例说明一段
    expect(notice?.textContent).toBe(HANT.sample.notice)
    const region = container.querySelector('section')
    expect(region?.getAttribute('aria-label')).toBe(HANT.sample.title)
    // 说明在正文之上
    expect(region?.firstElementChild).toBe(notice)
    expect([...container.querySelectorAll('h2')].map((h) => h.textContent)).toEqual([
      '2027 总论',
      '十二个月逐月',
    ])
    expect(container.querySelector('h3')?.textContent).toBe('2月（壬寅月）')
    expect(container.querySelector('strong')?.textContent).toBe('粗体')
    expect(container.querySelectorAll('li')).toHaveLength(2)

    act(() => button().click())
    expect(button().getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('section')).toBeNull()
    act(() => button().click())
    expect(container.querySelector('h3')?.textContent).toBe('2月（壬寅月）')
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('加载失败时提示，可再点一次重试', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(FIXTURE)
    act(() => root.render(<AnnualSample load={load} copy={HANT.sample} onOpen={() => {}} />))
    act(() => button().click())
    await settled()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(HANT.sample.failed)
    act(() => button().click())
    act(() => button().click())
    await settled()
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelector('h3')?.textContent).toBe('2月（壬寅月）')
  })

  it('正文开头的免责声明并入示例说明，同一块里不再有带底色的引用块', async () => {
    const disclaimer = '免责声明 **一句**。'
    const load = vi.fn(async () => `> ${disclaimer}\n\n${FIXTURE}\n\n> 结尾声明。`)
    act(() => root.render(<AnnualSample load={load} copy={HANT.sample} onOpen={() => {}} />))
    act(() => button().click())
    await settled()
    const notice = container.querySelector('[data-testid="annual-sample-notice"]')
    expect([...(notice?.querySelectorAll('p') ?? [])].map((p) => p.textContent)).toEqual([
      HANT.sample.notice,
      '免责声明 一句。',
    ])
    expect(notice?.querySelector('blockquote')).toBeNull()
    // 只并入开头那一段：正文里其余引用块照常渲染
    expect(container.querySelectorAll('blockquote')).toHaveLength(1)
    expect(splitLeadingQuote(FIXTURE)).toEqual({ quote: '', rest: FIXTURE })
  })

  it.each(['annual-east', 'annual-west'] as const)(
    '%s：脚本触发的展开不上报；访客第一次展开上报一次，收起再展开、示例重挂后再展开都不重复',
    async (tool) => {
      vi.mocked(trackEvent).mockClear()
      const load = vi.fn(async () => FIXTURE)
      function Page({ done }: { done: boolean }) {
        const onOpen = useSampleOpen(tool)
        return done && <AnnualSample load={load} copy={HANT.sample} onOpen={onOpen} />
      }
      act(() => root.render(<Page done />))
      act(() => button().click())
      await settled()
      expect(button().getAttribute('aria-expanded')).toBe('true')
      expect(trackEvent).not.toHaveBeenCalled()

      act(visitorClick)
      act(visitorClick)
      expect(vi.mocked(trackEvent).mock.calls).toEqual([['sample_report_open', { tool }]])

      act(visitorClick)
      act(visitorClick)
      act(() => root.render(<Page done={false} />))
      act(() => root.render(<Page done />))
      act(visitorClick)
      await settled()
      expect(trackEvent).toHaveBeenCalledTimes(1)
    },
  )

  it('入口按构建时的示例文件判定：没有文件的语言不给加载函数', () => {
    expect(annualSampleLoader('xx')).toBeNull()
  })
})
