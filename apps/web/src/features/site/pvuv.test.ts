import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../paraglide/runtime.js', () => ({ getLocale: () => 'en' }))

import { trackEvent, trackProductEvent } from '../analytics/track.ts'
import { pvuvExcludeAttribute, pvuvSiteId } from './pvuv.ts'

// 按 f.js 的 data-exclude 规则（`*` → `.*`，整段匹配）还原排除判断
function excluded(pathname: string) {
  return pvuvExcludeAttribute()
    .split(',')
    .some((pattern) =>
      new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(
        pathname,
      ),
    )
}

describe('pvuvExcludeAttribute', () => {
  it('客户端导航进入应用区时由 data-exclude 停止上报，公开路径不受影响', () => {
    for (const pathname of ['/app', '/app/x', '/account/billing', '/admin', '/api/health'])
      expect(excluded(pathname)).toBe(true)
    for (const pathname of ['/', '/apple', '/pricing', '/zh-hant/app', '/accounts', '/sample'])
      expect(excluded(pathname)).toBe(false)
  })

  it('认证页（含语言前缀）与分享页同样排除', () => {
    for (const pathname of [
      '/reset-password',
      '/zh-hant/reset-password',
      '/accept-invitation',
      '/ko/login',
      '/register',
      '/forgot-password',
      '/es/verify-email',
      '/s/sample/FAKE-TOKEN',
      '/zh-hant/s/sample/FAKE-TOKEN',
      '/s',
    ])
      expect(excluded(pathname)).toBe(true)
  })

  it('某站 site id 为空时不解析', () => {
    expect(pvuvSiteId('ganjiday.com', undefined, { west: '9WXDSwET', east: ' ' })).toBe('')
    expect(pvuvSiteId('arcanumber.com')).toBe('9WXDSwET')
    expect(pvuvSiteId('west.localhost')).toBe('')
  })
})

describe('产品事件转发 pvuv', () => {
  type Queued = ((...args: unknown[]) => void) & { q?: unknown[][] }
  let browser: { location: URL; pvuv?: Queued; plausible?: Queued }
  let nav: { userAgent: string; doNotTrack: string | null; globalPrivacyControl?: boolean }

  const go = (url: string) => {
    browser.location = new URL(url)
  }
  const sent = () => browser.pvuv?.q ?? []

  beforeEach(() => {
    browser = { location: new URL('https://arcanumber.com/pricing') }
    nav = { userAgent: 'Mozilla/5.0 (Macintosh)', doNotTrack: null }
    vi.stubGlobal('window', browser)
    vi.stubGlobal('navigator', nav)
    vi.stubGlobal('document', {
      cookie: '',
      getElementById: () => null,
      createElement: () => ({ setAttribute() {} }),
      head: { appendChild() {} },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // 与 Plausible 相同的归因属性：无首触 Cookie 时为 (none)
  const none = { source: '(none)', landing_path: '(none)' }

  it('公开页面转发字典事件与项目事件，带同一组归因属性；page_view 不转发', () => {
    trackEvent('page_view')
    trackEvent('checkout_start', { plan: 'pro' })
    trackProductEvent('tool_submit', { tool: 'bazi' })
    expect(sent()).toEqual([
      ['event', 'checkout_start', { ...none, locale: 'en', plan: 'pro', device: 'desktop' }],
      [
        'event',
        'tool_submit',
        { ...none, plan: '(none)', locale: 'en', device: 'desktop', tool: 'bazi' },
      ],
    ])
    // Plausible 照常收到页面浏览，pvuv 转发不影响模板通道
    expect(browser.plausible?.q?.map((args) => args[0])).toEqual([
      'pageview',
      'checkout_start',
      'tool_submit',
    ])
  })

  it('DNT / GPC、未登记或本地域名、应用区与敏感页路径、未配置 site id 时不发送', () => {
    nav.doNotTrack = '1'
    trackEvent('checkout_start')
    nav.doNotTrack = null
    nav.globalPrivacyControl = true
    trackProductEvent('tool_submit', { tool: 'bazi' })
    nav.globalPrivacyControl = false
    for (const url of [
      'https://xuanxue.example.workers.dev/pricing',
      'http://west.localhost:3000/pricing',
      'https://arcanumber.com/app/personal/chat',
      'https://arcanumber.com/account',
      'https://arcanumber.com/reset-password?token=FAKE',
      'https://ganjiday.com/zh-hant/accept-invitation?id=FAKE',
      'https://arcanumber.com/s/sample/FAKE',
    ]) {
      go(url)
      trackEvent('checkout_start')
    }
    expect(sent()).toEqual([])
    expect(pvuvSiteId('arcanumber.com', undefined, { west: '', east: 'x' })).toBe('')
  })
})
