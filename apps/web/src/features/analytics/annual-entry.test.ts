// @vitest-environment happy-dom

import { ANALYTICS_EVENT_PROPS } from '@xuanxue/shared/analytics'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../paraglide/runtime.js', async (original) => ({
  ...(await original<object>()),
  getLocale: () => 'en',
}))
const pvuv = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock('./pvuv.ts', async (original) => ({
  ...(await original<typeof import('./pvuv.ts')>()),
  sendPvuvEvent: pvuv.send,
}))

import { YEARLY_TOOL_LOCALES, YEARLY_TOOL_PATHS } from '../east-content/yearly-tool/paths.ts'
import { toolHref } from '../tools/tool-href.ts'
import { YEARLY_FORECAST_PATHS } from '../west-content/yearly-forecast/paths.ts'
import { watchAnnualEntries } from './annual-entry.ts'
import { ANNUAL_PAGE_HREFS, isAnnualPageHref } from './annual-pages.ts'

type Call = [name: string, options: { u: string; props: Record<string, string> }]
type Queue = ((...args: unknown[]) => void) & { q?: unknown[][] }
const target = window as unknown as { plausible?: Queue; pvuv?: Queue }

let plausible: ReturnType<typeof vi.fn>
let stop: () => void

const link = (placement: string | null, href = '/yearly-forecast') => {
  const a = document.createElement('a')
  a.href = href
  if (placement !== null) a.setAttribute('data-annual-entry', placement)
  // 点在链接里的子元素上也要认得出
  a.appendChild(document.createElement('span'))
  // 测试环境不真的跳转
  a.addEventListener('click', (event) => event.preventDefault())
  document.body.appendChild(a)
  return a.firstElementChild as HTMLElement
}
const fire = (element: HTMLElement, type: string, init: MouseEventInit = {}) =>
  element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }))
const sent = () =>
  (plausible.mock.calls as unknown as Call[]).map(([name, { props }]) => [name, props.placement])

beforeEach(() => {
  sessionStorage.clear()
  pvuv.send.mockClear()
  plausible = vi.fn()
  target.plausible = plausible as unknown as Queue
  stop = watchAnnualEntries()
})
afterEach(() => {
  stop()
  document.body.replaceChildren()
  delete target.plausible
  delete target.pvuv
  vi.unstubAllGlobals()
})

describe('annual_entry_click', () => {
  it('三个取值各发一次，两个通道属性相同', () => {
    for (const placement of ANALYTICS_EVENT_PROPS.annual_entry_click.placement) {
      plausible.mockClear()
      pvuv.send.mockClear()
      fire(link(placement), 'click')
      expect(sent()).toEqual([['annual_entry_click', placement]])
      expect(pvuv.send.mock.calls).toEqual([
        ['annual_entry_click', expect.objectContaining({ placement, locale: 'en' })],
      ])
    }
  })

  it('中键打开新标签只触发 auxclick，记一次；右键不记', () => {
    const element = link('footer')
    fire(element, 'auxclick', { button: 1 })
    fire(element, 'auxclick', { button: 2 })
    expect(sent()).toEqual([['annual_entry_click', 'footer']])
  })

  it('没有标记的链接、取值不在白名单的标记、指向当前页自己的链接都不发', () => {
    fire(link('footer', window.location.pathname), 'click')
    fire(link(null), 'click')
    fire(link('header'), 'click')
    fire(document.body, 'click')
    expect(plausible).not.toHaveBeenCalled()
    expect(pvuv.send).not.toHaveBeenCalled()
  })

  it('访客开启 GPC 时不发，也不补发上一页暂存的点击', () => {
    stop()
    target.plausible = Object.assign(vi.fn(), {
      q: [['annual_entry_click', { u: 'https://a.example/', props: { placement: 'footer' } }]],
    }) as unknown as Queue
    stop = watchAnnualEntries()
    window.dispatchEvent(new Event('pagehide'))
    expect(sessionStorage).toHaveLength(1)

    stop()
    target.plausible = plausible as unknown as Queue
    vi.stubGlobal(
      'navigator',
      Object.create(navigator, { globalPrivacyControl: { value: true, configurable: true } }),
    )
    stop = watchAnnualEntries()
    fire(link('home_banner'), 'click')
    expect(plausible).not.toHaveBeenCalled()
    expect(pvuv.send).not.toHaveBeenCalled()
    expect(sessionStorage).toHaveLength(0)
  })
})

describe('脚本还没加载完就跳走', () => {
  it('只暂存还在排队的入口点击，下一页补发一次并删除；原页面地址保留', () => {
    const entry = { u: 'https://a.example/zh-hant', props: { placement: 'home_banner' } }
    const waiting = [
      ['pageview', { u: 'https://a.example/zh-hant', props: {} }],
      ['annual_entry_click', entry],
    ]
    const waitingPvuv = [
      ['event', 'paywall_view', {}],
      ['event', 'annual_entry_click', { placement: 'home_banner' }],
    ]
    target.plausible = Object.assign(vi.fn(), { q: waiting }) as unknown as Queue
    target.pvuv = Object.assign(vi.fn(), { q: waitingPvuv }) as unknown as Queue
    window.dispatchEvent(new Event('pagehide'))
    // 从原队列拿走：页面经后退恢复、脚本随后加载时不会再发一次
    expect(waiting.map(([name]) => name)).toEqual(['pageview'])
    expect(waitingPvuv.map(([, name]) => name)).toEqual(['paywall_view'])

    stop()
    target.plausible = plausible as unknown as Queue
    delete target.pvuv
    stop = watchAnnualEntries()
    expect(plausible.mock.calls).toEqual([['annual_entry_click', entry]])
    expect(pvuv.send.mock.calls).toEqual([['annual_entry_click', { placement: 'home_banner' }]])

    stop()
    stop = watchAnnualEntries()
    expect(plausible).toHaveBeenCalledTimes(1)
    expect(pvuv.send).toHaveBeenCalledTimes(1)
  })

  it('脚本已加载（没有队列）时不暂存', () => {
    fire(link('inline_cta'), 'click')
    window.dispatchEvent(new Event('pagehide'))
    expect(sessionStorage).toHaveLength(0)
  })
})

describe('年度报告页地址表', () => {
  it('与两站各语言的页面地址一致', () => {
    const paths = [
      ...YEARLY_TOOL_LOCALES.map((locale) => toolHref(YEARLY_TOOL_PATHS[locale], locale)),
      ...Object.entries(YEARLY_FORECAST_PATHS).map(([locale, path]) => toolHref(path, locale)),
    ]
    expect([...ANNUAL_PAGE_HREFS].sort()).toEqual(paths.map(decodeURI).sort())
    for (const path of paths) expect(isAnnualPageHref(path)).toBe(true)
  })

  it('同名的其他地址不算', () => {
    for (const href of ['/2027流年', '/bazi-2027/x', 'https://a.example/bazi-2027', '#x', '/%'])
      expect(isAnnualPageHref(href)).toBe(false)
  })
})
