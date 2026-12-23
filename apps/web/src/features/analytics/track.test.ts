import { FIRST_TOUCH_COOKIE, parseFirstTouch, readCookie } from '@xuanxue/shared/analytics'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../paraglide/runtime.js', () => ({ getLocale: () => 'zh' }))

import { templateConfig } from '../../server/template-config.ts'
import { TOKEN_ADDRESS_EVENT } from './referrer-policy.ts'
import {
  ensureFirstTouch,
  reloadSharePage,
  startClarity,
  trackEvent,
  trackProductEvent,
} from './track.ts'

type Queued = ((...args: unknown[]) => void) & { q?: unknown[][] }
let browser: { location: URL; plausible?: Queued }
let nav: { userAgent: string; doNotTrack: string | null }
let scripts: { id?: string; src?: string; textContent?: string; 'data-domain'?: string }[]
let cookie: string
let windowEvents: EventTarget

const go = (path: string) => {
  browser.location = new URL(path, 'https://acme.example')
}
const queue = () => browser.plausible?.q ?? []

beforeEach(() => {
  cookie = ''
  scripts = []
  windowEvents = new EventTarget()
  browser = Object.assign(
    { location: new URL('https://acme.example/guides/x?utm_source=chatgpt&token=secret') },
    { addEventListener: windowEvents.addEventListener.bind(windowEvents) },
  )
  nav = { userAgent: 'Mozilla/5.0 (Macintosh)', doNotTrack: null }
  vi.stubGlobal('window', browser)
  vi.stubGlobal('navigator', nav)
  vi.stubGlobal('document', {
    referrer: '',
    get cookie() {
      return cookie
    },
    set cookie(value: string) {
      cookie = value.split(';')[0] ?? ''
    },
    getElementById: (id: string) => scripts.find((script) => script.id === id) ?? null,
    createElement: () => ({
      setAttribute(this: Record<string, string>, name: string, value: string) {
        this[name] = value
      },
    }),
    head: { appendChild: (script: { id?: string; src?: string }) => scripts.push(script) },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('trackEvent', () => {
  it('首触只写一次，并随事件带上统一属性与脱敏 URL', () => {
    ensureFirstTouch()
    go('/pricing?utm_source=other')
    ensureFirstTouch()
    const touch = parseFirstTouch(readCookie(cookie, FIRST_TOUCH_COOKIE))
    expect(touch).toMatchObject({ source: 'chatgpt', landingPath: '/guides/x' })

    go('/reset-password?token=secret')
    trackEvent('page_view')
    trackEvent('checkout_start', { plan: 'pro' })
    expect(queue()).toEqual([
      [
        'pageview',
        {
          u: 'https://acme.example/reset-password',
          props: {
            source: 'chatgpt',
            landing_path: '/guides/x',
            locale: 'zh',
            plan: '(none)',
            device: 'desktop',
            entry: '(none)',
          },
        },
      ],
      [
        'checkout_start',
        {
          u: 'https://acme.example/reset-password',
          props: expect.objectContaining({ plan: 'pro' }),
        },
      ],
    ])
    expect(JSON.stringify(queue())).not.toContain('secret')
  })

  it('从分享页进站：页面浏览、字典事件与工具事件都不带分享令牌，旧 Cookie 里的原始路径同样遮掉', () => {
    go('/zh-hant/s/bazi/RAW-TOKEN')
    ensureFirstTouch()
    expect(cookie).not.toContain('RAW-TOKEN')
    trackEvent('page_view')
    const touch = parseFirstTouch(readCookie(cookie, FIRST_TOUCH_COOKIE))
    cookie = `${FIRST_TOUCH_COOKIE}=${encodeURIComponent(
      JSON.stringify({ ...touch, landingPath: '/zh-hant/s/bazi/RAW-TOKEN' }),
    )}`
    go('/pricing')
    trackEvent('paywall_view')
    trackProductEvent('tool_submit', { tool: 'bazi' })
    const sent = queue() as [string, { u: string; props: Record<string, string> }][]
    expect(sent.map(([name, { u, props }]) => [name, u, props.landing_path])).toEqual([
      ['pageview', 'https://acme.example/zh-hant/s/:token', '/zh-hant/s/:token'],
      ['paywall_view', 'https://acme.example/pricing', '/zh-hant/s/:token'],
      ['tool_submit', 'https://acme.example/pricing', '/zh-hant/s/:token'],
    ])
  })

  it('示例展开带专属属性；取值不在白名单时整条不发，GPC 时不发', () => {
    trackEvent('sample_report_open', { tool: 'annual-west' })
    expect(queue()).toEqual([
      [
        'sample_report_open',
        expect.objectContaining({ props: expect.objectContaining({ tool: 'annual-west' }) }),
      ],
    ])
    trackEvent('sample_report_open', { tool: 'Alice 1990' as never })
    trackEvent('annual_entry_click', {} as never)
    Object.assign(nav, { globalPrivacyControl: true })
    trackEvent('sample_report_open', { tool: 'annual-east' })
    expect(queue()).toHaveLength(1)
  })

  it('脚本加载前事件先进队列且限长，加载后直接交给脚本', () => {
    for (let i = 0; i < 150; i += 1) trackEvent('page_view')
    expect(queue().length).toBe(100)
    const loaded = vi.fn()
    browser.plausible = loaded as Queued
    trackEvent('paywall_view')
    expect(loaded).toHaveBeenCalledWith('paywall_view', expect.anything())
  })

  it('后台路径或 DNT 时不上报也不写 Cookie', () => {
    go('/admin/users')
    trackEvent('page_view')
    ensureFirstTouch()
    expect(queue()).toEqual([])
    expect(cookie).toBe('')

    go('/')
    nav.doNotTrack = '1'
    trackEvent('page_view')
    ensureFirstTouch()
    expect(queue()).toEqual([])
    expect(cookie).toBe('')
  })

  it('模板关闭分析时不上报也不写 Cookie', () => {
    const { features } = templateConfig
    Object.assign(templateConfig, { features: { ...features, analytics: false } })
    try {
      trackEvent('page_view')
      ensureFirstTouch()
      expect(queue()).toEqual([])
      expect(cookie).toBe('')
    } finally {
      Object.assign(templateConfig, { features })
    }
  })
})

describe('trackEvent 多站', () => {
  const config = (fallback = '') => ({
    id: 'xuanxue-plausible',
    textContent: JSON.stringify({
      sites: { 'ganjiday.com': 'ganjiday.com', 'arcanumber.com': 'arcanumber.com' },
      fallback,
      scriptUrl: 'https://stats.example/js/script.manual.js',
    }),
  })
  const plausibleScripts = () =>
    scripts.filter((script) => script.id === 'xuanxue-plausible-script')

  it('按访问域名插入一次对应 site 的脚本，加载前的事件进队列等待补发', () => {
    scripts.push(config())
    browser.location = new URL('https://www.arcanumber.com/pricing')
    trackEvent('page_view')
    trackEvent('checkout_start', { plan: 'pro' })
    expect(plausibleScripts()).toEqual([
      expect.objectContaining({
        src: 'https://stats.example/js/script.manual.js',
        'data-domain': 'arcanumber.com',
      }),
    ])
    expect(queue().map((args) => args[0])).toEqual(['pageview', 'checkout_start'])
    // 脚本加载后接管 window.plausible，后续事件直接交给它。
    const loaded = vi.fn()
    browser.plausible = loaded as Queued
    trackEvent('paywall_view')
    expect(loaded).toHaveBeenCalledWith('paywall_view', expect.anything())
    expect(plausibleScripts()).toHaveLength(1)
  })

  it('工具页等产品事件走同一通道：插入本站脚本，附带归因属性，DNT 时不上报', () => {
    scripts.push(config())
    browser.location = new URL('https://ganjiday.com/zh-hant/bazi')
    trackProductEvent('unlock_click', { tool: 'bazi-full', site: 'east', locale: 'zh-Hant' })
    expect(plausibleScripts()[0]?.['data-domain']).toBe('ganjiday.com')
    expect(queue()).toEqual([
      [
        'unlock_click',
        {
          u: 'https://ganjiday.com/zh-hant/bazi',
          props: {
            source: '(none)',
            landing_path: '(none)',
            locale: 'zh-Hant',
            plan: '(none)',
            device: 'desktop',
            entry: '(none)',
            tool: 'bazi-full',
            site: 'east',
          },
        },
      ],
    ])

    nav.doNotTrack = '1'
    trackProductEvent('tool_submit', { tool: 'bazi' })
    expect(queue()).toHaveLength(1)
  })

  it('另一个访问域名得到自己的 site', () => {
    scripts.push(config('fallback-site'))
    browser.location = new URL('https://ganjiday.com/')
    trackEvent('page_view')
    expect(plausibleScripts()[0]?.['data-domain']).toBe('ganjiday.com')
  })

  it('未登记域名退回兜底；无兜底时不插入脚本并清空队列', () => {
    scripts.push(config('fallback-site'))
    browser.location = new URL('https://xuanxue.workers.dev/')
    trackEvent('page_view')
    expect(plausibleScripts()[0]?.['data-domain']).toBe('fallback-site')

    scripts = [config()]
    browser.plausible = Object.assign(vi.fn(), { q: [['pageview', {}]] }) as Queued
    trackEvent('page_view')
    expect(plausibleScripts()).toEqual([])
    expect(queue()).toEqual([])
    expect(browser.plausible).not.toHaveBeenCalled()
  })
})

describe('reloadSharePage', () => {
  it('输出过 Cloudflare 脚本的文档进入分享页时整页重载，直接打开的分享页与其他页面不动', () => {
    const reload = vi.fn()
    const at = (path: string) => {
      browser.location = Object.assign(new URL(path, 'https://acme.example'), { reload })
      reloadSharePage()
    }
    at('/zh-hant/s/bazi/T')
    // 守门代码在脚本前定义，脚本没下载完时值是 undefined
    Object.defineProperty(browser, '__cfBeacon', { get: () => undefined, configurable: true })
    at('/pricing')
    expect(reload).not.toHaveBeenCalled()
    at('/zh-hant/s/bazi/T')
    expect(reload).toHaveBeenCalledTimes(1)
  })
})

describe('startClarity', () => {
  it('默认关闭：未配置项目 ID 时任何页面都不加载', () => {
    startClarity('/', false)
    expect(scripts).toEqual([])
  })

  it('配置后只在公开页加载一次，应用区与 DNT 不加载', () => {
    const { analytics } = templateConfig
    Object.assign(templateConfig, { analytics: { ...analytics, clarityProjectId: 'abc123' } })
    try {
      startClarity('/app/personal/chat', false)
      startClarity('/pricing', true)
      expect(scripts).toEqual([])
      nav.doNotTrack = '1'
      startClarity('/', false)
      expect(scripts).toEqual([])
      nav.doNotTrack = null
      startClarity('/', false)
      startClarity('/pricing', false)
      expect(scripts.map((script) => script.src)).toEqual(['https://www.clarity.ms/tag/abc123'])
      const reload = vi.fn()
      browser.location = Object.assign(new URL('https://acme.example/app/x'), { reload })
      startClarity('/app/x', false)
      expect(reload).toHaveBeenCalledTimes(1)
      startClarity('/pricing', true)
      expect(reload).toHaveBeenCalledTimes(2)
      // 同一路径只多了带令牌的查询参数：按地址变化的通知先停、再重载，不等路径变化
      const calls: string[] = []
      Object.assign(browser, { clarity: (command: string) => calls.push(command) })
      reload.mockImplementation(() => calls.push('reload'))
      windowEvents.dispatchEvent(new Event(TOKEN_ADDRESS_EVENT))
      expect(calls).toEqual(['stop', 'reload'])
    } finally {
      Object.assign(templateConfig, { analytics })
    }
  })

  // 替身照 clarity-js 的 core/history.ts：地址变了就停止并在 250 毫秒后重启，重启时记下当时的地址；停止不撤掉已排队的重启
  it('普通地址变化已排队重启，随后进入带令牌地址而新文档迟迟未到：期间不以该地址重启', async () => {
    vi.useFakeTimers()
    vi.resetModules()
    const { templateConfig: config } = await import('../../server/template-config.ts')
    const { analytics } = config
    try {
      const policy = await import('./referrer-policy.ts')
      const track = await import('./track.ts')
      Object.assign(config, { analytics: { ...analytics, clarityProjectId: 'abc123' } })
      const [assign, reload] = [vi.fn(), vi.fn()]
      const go = (_state: unknown, _title: string, url: string) => {
        browser.location = Object.assign(new URL(url, browser.location), { assign, reload })
      }
      go(null, '', '/tarot')
      const history = { pushState: go, replaceState: go }
      Object.assign(browser, {
        history,
        dispatchEvent: windowEvents.dispatchEvent.bind(windowEvents),
      })
      policy.installReferrerPolicy()
      track.startClarity('/tarot', false)

      const recorded: string[] = []
      let url: string | null = null
      const stop = () => {
        url = null
      }
      const start = () => {
        url = browser.location.href
        recorded.push(url)
      }
      start()
      const change = history.pushState
      history.pushState = (...args) => {
        change(...args)
        if (url === null || url === browser.location.href) return
        stop()
        setTimeout(start, 250)
      }
      Object.assign(browser, { clarity: (command: string) => command === 'stop' && stop() })

      history.pushState({}, '', '/pricing')
      vi.advanceTimersByTime(100)
      history.pushState({}, '', '/app/acme/billing-return?token=T')
      // 路由已按新地址渲染，应用区判断随之执行：不能用重载取消正在进行的前往
      track.startClarity('/app/acme/billing-return', policy.documentSawTokenAddress())
      vi.advanceTimersByTime(5000)
      expect(recorded).toEqual(['https://acme.example/tarot', 'https://acme.example/pricing'])
      expect(assign.mock.calls).toEqual([['https://acme.example/app/acme/billing-return?token=T']])
      expect(reload).not.toHaveBeenCalled()
    } finally {
      Object.assign(config, { analytics })
      vi.useRealTimers()
    }
  })
})
