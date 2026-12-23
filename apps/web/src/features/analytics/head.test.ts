import { runInNewContext } from 'node:vm'
import { isSharePath } from '@xuanxue/shared/route-path'
import { themeInitScript } from '@xuanxue/ui/project'
import { describe, expect, it, vi } from 'vitest'
import { testLocale } from '../i18n/test-locales.ts'

vi.mock('../seo/origin.functions.ts', () => ({
  getSeoOrigin: vi.fn(),
}))
vi.mock('../admin/settings-announcement.functions.ts', () => ({ getAnnouncement: vi.fn() }))
vi.mock('../marketing/content.functions.ts', () => ({ getBlogLocales: vi.fn() }))
vi.mock('../app-shell/impersonation-banner.tsx', () => ({ ImpersonationBanner: () => null }))
vi.mock('../app-shell/announcement-banner.tsx', () => ({ AnnouncementBanner: () => null }))
vi.mock('../i18n/language-controls.tsx', () => ({
  LanguageMenu: () => null,
  LanguageDropdown: () => null,
}))
vi.mock('../i18n/language-select.tsx', () => ({ LanguageSelect: () => null }))

import { baseLocale, getLocale, overwriteGetLocale } from '../../paraglide/runtime.js'
import { Route } from '../../routes/__root.tsx'
import { templateConfig } from '../../server/template-config.ts'
import { headerMenuDismissScript } from '../site/header-menu-script.ts'
import { siteFontScript, siteThemeScript } from '../site/theme.ts'
import { analyticsHeadScripts, cloudflareGuardScript, shareReferrerMeta } from './head.ts'

const site = { domain: 'acme-staging', scriptUrl: 'https://plausible.example/js/script.manual.js' }

describe('分析脚本页面 head', () => {
  // 未登记 Host 不输出 Cloudflare beacon，便于单独断言 Plausible 部分
  const preview = { id: 'west', known: false } as const

  it('Plausible 按环境注入本站 site，应用区加载，后台与接口不加载', () => {
    for (const pathname of ['/', '/zh/pricing', '/app/personal/chat', '/account'])
      expect(analyticsHeadScripts(pathname, preview, templateConfig, site)).toEqual([
        { src: site.scriptUrl, defer: true, 'data-domain': 'acme-staging' },
      ])
    for (const pathname of ['/admin', '/admin/users', '/api/health'])
      expect(analyticsHeadScripts(pathname, preview, templateConfig, site)).toEqual([])
    expect(analyticsHeadScripts('/', preview, templateConfig, null)).toEqual([])
  })

  it('多站时只输出内联映射，不带 data-domain 的脚本，后台与接口同样不输出', () => {
    const multi = { ...site, domain: '', sites: { 'a.example': 'a', 'b.example': 'b</script>' } }
    for (const pathname of ['/', '/app/personal/chat']) {
      const scripts = analyticsHeadScripts(pathname, preview, templateConfig, multi)
      expect(scripts).toEqual([
        { type: 'application/json', id: 'xuanxue-plausible', children: expect.any(String) },
      ])
      const children = (scripts[0] as { children: string }).children
      expect(children).not.toContain('<')
      expect(JSON.parse(children)).toEqual({
        sites: multi.sites,
        fallback: '',
        scriptUrl: site.scriptUrl,
      })
      expect(JSON.stringify(scripts)).not.toContain('data-domain')
    }
    for (const pathname of ['/admin', '/api/health'])
      expect(analyticsHeadScripts(pathname, preview, templateConfig, multi)).toEqual([])
  })

  it('默认页面 head 无 PostHog 或 beacon，主题、站点主题与页头菜单内联脚本保持原样，没有语言建议脚本', async () => {
    const head = Route.options.head
    if (!head) throw new Error('Root head is missing')
    const inline = (_pathname: string) => [
      // 站点默认主题须排在模板主题脚本之前（西方站首次到访写入浅色，features/site/theme.ts）
      { children: siteThemeScript() },
      { children: themeInitScript() },
      // 页头菜单水合前也能 Esc / 点外部关闭（features/site/header-menu.tsx）
      { children: headerMenuDismissScript() },
      { children: siteFontScript('west', getLocale()) },
      // 语言切换提示只在客户端出现，head 中没有语言建议脚本（使用者 2026-11-20）
    ]
    for (const pathname of ['/', '/zh-hant/pricing', '/app/personal/chat', '/admin/users']) {
      const result = await head({ matches: [{ pathname }] } as Parameters<typeof head>[0])
      expect(result?.scripts).toEqual(inline(pathname))
      // 字体样式表由脚本插入，不以阻塞渲染的 <link rel="stylesheet"> 出现
      expect(result?.links?.filter((link) => link?.rel === 'stylesheet')).toHaveLength(1)
      expect(JSON.stringify(result?.scripts)).not.toMatch(/posthog|beacon|locale-suggestion/i)
    }
  })

  it('按站点 token 在已登记域名的公开页面输出 defer beacon，应用、后台与预览域名不输出', () => {
    const beacon = (token: string) => [
      { children: cloudflareGuardScript() },
      {
        src: 'https://static.cloudflareinsights.com/beacon.min.js',
        defer: true,
        'data-cf-beacon': `{"token":"${token}","spa":false}`,
      },
    ]
    const east = { id: 'east', known: true } as const
    const west = { id: 'west', known: true } as const
    expect(analyticsHeadScripts('/zh-hant/pricing', east, templateConfig)).toEqual(
      beacon('21bda25feef743088c8ca9fb63b76a36'),
    )
    expect(analyticsHeadScripts('/pricing', west, templateConfig)).toEqual(
      beacon('aa32b146781b4880aa9686d85c3a8f66'),
    )
    expect(analyticsHeadScripts('/pricing', { id: 'west', known: false }, templateConfig)).toEqual(
      [],
    )
    for (const pathname of ['/app', '/account', '/admin', '/admin/users', '/api/health'])
      expect(analyticsHeadScripts(pathname, west, templateConfig)).toEqual([])
  })

  it('分享页不输出 Cloudflare 脚本（语言前缀、大小写与编码写法都算），普通公开页面照旧一个', () => {
    const site = { id: 'east', known: true } as const
    const beacons = (pathname: string, sawSharePage?: boolean) =>
      analyticsHeadScripts(
        pathname,
        site,
        templateConfig,
        null,
        null,
        pathname,
        sawSharePage,
      ).filter((script) => 'data-cf-beacon' in script).length
    const prefixes = ['', ...templateConfig.i18n.locales.map((locale) => `/${locale}`)]
    for (const prefix of prefixes)
      for (const path of [
        '/s/bazi/T',
        '/S/bazi/T',
        '/%73/bazi/T',
        '/s%2Fbazi%2FT',
        '/s%252Fbazi/T',
        '//s/bazi/T',
        '/s',
        '/share-card/bazi/T.png',
      ])
        expect(beacons(`${prefix}${path}`), `${prefix}${path}`).toBe(0)
    for (const path of [
      '/',
      '/pricing',
      '/zh-hant/pricing',
      '/zh-hans/2027流年',
      '/ko/만세력',
      '/samples/s',
    ])
      expect(beacons(path), path).toBe(1)
    // 文档到过分享页：站内跳到别的页面、再回来都不补上
    for (const path of ['/', '/zh-hant/pricing', '/s/bazi/T'])
      expect(beacons(path, true), path).toBe(0)
  })

  /** 在独立环境里执行守门代码，返回可换地址的 window */
  const guarded = (pathname: string) => {
    const listeners: (() => void)[] = []
    const window: Record<string, unknown> & { location: { pathname: string } } = {
      location: { pathname },
      addEventListener: (_name: string, listener: () => void) => listeners.push(listener),
    }
    window.window = window
    const run = () => runInNewContext(cloudflareGuardScript(), window)
    run()
    return {
      window,
      run,
      go: (path: string) => {
        window.location.pathname = path
        for (const listener of listeners) listener()
      },
    }
  }
  const active = (window: Record<string, unknown>) => {
    window.__cfBeacon = { token: 'x' }
    return window.__cfBeacon !== undefined
  }

  it('Cloudflare 守门代码认的分享路径与 isSharePath 一致', () => {
    const prefixes = ['', '/', ...templateConfig.i18n.locales.map((locale) => `/${locale}`)]
    for (const prefix of prefixes)
      for (const path of [
        '/s/bazi/T',
        '/S/bazi/T',
        '/%73/bazi/T',
        '/s%2Fbazi%2FT',
        '/s%252Fbazi/T',
        '/s%5Cbazi/T',
        '/%2573/bazi/T',
        '//s/bazi/T',
        '/s',
        '/share-card/bazi/T.png',
        '/Share%2Dcard/bazi/T.png',
        '/',
        '/pricing',
        '/samples/s',
        '/s1/x',
        '/2027流年',
        '/%EB%A7%8C%EC%84%B8%EB%A0%A5',
      ]) {
        const full = `${prefix}${path}`
        expect(!active(guarded(full).window), full).toBe(isSharePath(full))
      }
  })

  it('Cloudflare 守门代码：到过分享页就一直读不到配置，再执行一次也不恢复', () => {
    const { window, run, go } = guarded('/pricing')
    expect(active(window)).toBe(true)
    run()
    expect(window.__cfBeacon).toEqual({ token: 'x' })
    go('/zh-hant/s/bazi/T')
    expect(active(window)).toBe(false)
    // 快速后退又前进：没人读取也要记住到过分享页
    const quick = guarded('/pricing')
    quick.go('/s/bazi/T')
    quick.go('/pricing')
    quick.run()
    expect(active(quick.window)).toBe(false)
  })

  it('分享页把来源收紧到域名，站内跳走后换回默认，其他页面不输出', () => {
    const policy = (path: string, sawSharePage: boolean) =>
      shareReferrerMeta(path, sawSharePage).map((meta) => meta.content)
    expect(policy('/zh-hant/s/bazi/T', true)).toEqual(['strict-origin'])
    expect(policy('/pricing', true)).toEqual(['strict-origin-when-cross-origin'])
    expect(policy('/pricing', false)).toEqual([])
  })

  it('根 head 把 loader 的 pvuv 映射输出到公开页，敏感页与应用区不输出', async () => {
    const head = Route.options.head
    if (!head) throw new Error('Root head is missing')
    const pvuv = {
      fallback: '',
      sites: { 'arcanumber.com': '9WXDSwET', 'ganjiday.com': 'jphDLWjj' },
    }
    const loaderData = { site: { id: 'west', known: true }, pvuv }
    const configTags = async (pathname: string) =>
      (
        await head({ matches: [{ pathname }], loaderData } as unknown as Parameters<typeof head>[0])
      )?.scripts?.filter((script) => script && 'id' in script && script.id === 'xuanxue-pvuv')
    for (const pathname of ['/', '/zh-hant/pricing', '/numerology-calculator'])
      expect(await configTags(pathname)).toHaveLength(1)
    for (const pathname of ['/reset-password', '/zh-hant/accept-invitation', '/s/sample/T', '/app'])
      expect(await configTags(pathname)).toEqual([])
  })

  // 路由按内容去重 head 脚本（TanStack appendUniqueUserTags），客户端的页头菜单脚本是空串（header-menu-script.ts）：
  // 客户端视角下再有一个相同的脚本就会少一个，服务端 HTML 里其后的统计配置脚本错位，水合报 #418（日语页曾输出空字体脚本）
  it('各站各语言的根 head 脚本在客户端视角下互不相同，没有空脚本', async () => {
    const head = Route.options.head
    if (!head) throw new Error('Root head is missing')
    const loaderData = {
      plausible: {
        domain: '',
        scriptUrl: 'https://stats.ganjiday.com/js/script.manual.js',
        sites: { 'ganjiday.com': 'ganjiday.com', 'arcanumber.com': 'arcanumber.com' },
      },
      pvuv: { fallback: '', sites: { 'arcanumber.com': '9WXDSwET', 'ganjiday.com': 'jphDLWjj' } },
    }
    const menu = headerMenuDismissScript()
    try {
      for (const id of ['east', 'west'] as const)
        for (const locale of templateConfig.i18n.locales) {
          overwriteGetLocale(() => testLocale(locale))
          const scripts = (
            await head({
              matches: [{ pathname: '/' }],
              loaderData: { ...loaderData, site: { id, known: true } },
            } as unknown as Parameters<typeof head>[0])
          )?.scripts
          const label = `${id} ${locale}`
          expect(scripts?.length, label).toBeGreaterThan(0)
          expect(
            scripts?.filter((script) => script && 'children' in script && script.children === ''),
            label,
          ).toEqual([])
          const client = (scripts ?? []).map((script) =>
            JSON.stringify(
              script && 'children' in script && script.children === menu
                ? { ...script, children: '' }
                : script,
            ),
          )
          expect(new Set(client).size, label).toBe(client.length)
        }
    } finally {
      overwriteGetLocale(() => baseLocale)
    }
  })
})
