import { runInNewContext } from 'node:vm'
import { isTokenAddress } from '@xuanxue/shared/route-path'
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
import { analyticsHeadScripts, cloudflareGuardScript } from './head.ts'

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
    const beacons = (pathname: string, beaconAllowed?: boolean) =>
      analyticsHeadScripts(
        pathname,
        site,
        templateConfig,
        null,
        null,
        pathname,
        beaconAllowed,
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
    // 文档到过带令牌的地址：站内跳到别的页面、再回来都不补上
    for (const path of ['/', '/zh-hant/pricing', '/s/bazi/T'])
      expect(beacons(path, false), path).toBe(0)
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

describe('Cloudflare 守门代码', () => {
  /** 在独立环境里执行守门代码，返回可换地址的 window */
  const guarded = (pathname: string, search = '') => {
    const listeners: (() => void)[] = []
    const window: Record<string, unknown> & { location: { pathname: string; search: string } } = {
      location: { pathname, search },
      addEventListener: (_name: string, listener: () => void) => listeners.push(listener),
    }
    window.window = window
    const run = () => runInNewContext(cloudflareGuardScript(), window)
    run()
    return {
      window,
      run,
      go: (path: string) => {
        window.location = { pathname: path, search: '' }
        for (const listener of listeners) listener()
      },
    }
  }
  const active = (window: Record<string, unknown>) => {
    window.__cfBeacon = { token: 'x' }
    return window.__cfBeacon !== undefined
  }

  it('可以安全放进内联 script：一行、不含尖括号', () => {
    expect(cloudflareGuardScript()).not.toMatch(/[<\n]/)
  })

  it('路径判断与 isTokenAddress 完全一致：语言前缀、编码、点段、反斜杠、空段的全部组合', () => {
    const parts = [
      's',
      'S',
      '\u017f',
      '%73',
      '%2573',
      'share-card',
      'Share%2Dcard',
      'zh',
      'zh-Hant',
      'pricing',
      'x%2F..%2Fs',
      'x%2F..',
      's%2F..',
      '%252e%252e',
      '..%5Cs',
      '.',
      '..',
      '',
      '%ZZ',
      '%C0',
      '2027流年',
    ]
    // 一个守门环境反复换地址太慢也会记住结果，每条地址单独执行
    const paths = [
      ...parts.flatMap((a) => parts.flatMap((b) => [`/${a}`, `/${a}/${b}`, `/${a}/${b}/T`])),
      ...parts.flatMap((a) => parts.map((b) => `/x/${a}/${b}/T`)),
      // 审查点名的两种写法，与解不到底的多重编码
      '/x%2F..%2Fs/sample/T',
      '/x/%252e%252e/s/sample/T',
      `/%${'25'.repeat(9)}73/T`,
      `/%${'25'.repeat(12)}73/T`,
    ]
    const wrong = [...new Set(paths)].filter(
      (path) => active(guarded(path).window) === isTokenAddress(path),
    )
    expect(wrong).toEqual([])
    expect(isTokenAddress('/x%2F..%2Fs/sample/T')).toBe(true)
    expect(isTokenAddress('/x/%252e%252e/s/sample/T')).toBe(true)
  }, 60_000)

  it('查询参数判断与 isTokenAddress 一致', () => {
    for (const [address, expected] of [
      ['/reset-password?token=T', true],
      ['/reset-password?error=INVALID_TOKEN', false],
      ['/zh/accept-invitation?id=1', true],
      ['/login?redirect=%2Faccept-invitation%3Fid%3D1', true],
      ['/login?redirect=%252Faccept-invitation%253Fid%253D1', true],
      ['/login?redirect=%2Fzh%2Fs%2Fsample%2FT', true],
      ['/login?redirect=%2Fapp', false],
      ['/app/demo/chat/context?token=T', true],
      ['/app/demo/billing-return?provider=stripe&providerRef=cs_1', true],
      // 本站的解锁参数，与账单页回跳地址里套着的
      ['/numerology-calculator?unlock=T', true],
      ['/ko/%EB%A7%8C%EC%84%B8%EB%A0%A5?checkout=success&unlock=T', true],
      ['/login?redirect=%2Fapp%3FreturnTo%3D%252Ftarot%253Funlock%253DT', true],
      ['/login?redirect=https%3A%2F%2Farcanumber.com%2Fs%2Fsample%2FT', true],
      ['/pricing?utm_source=x&id=1', false],
      ['/pricing?q=100%', false],
    ] as const) {
      const { pathname, search } = new URL(address, 'https://acme.example')
      expect(isTokenAddress(pathname, search), address).toBe(expected)
      expect(!active(guarded(pathname, search).window), address).toBe(expected)
    }
  })

  it('到过带令牌的地址就一直读不到配置，再执行一次也不恢复', () => {
    const { window, run, go } = guarded('/pricing')
    expect(active(window)).toBe(true)
    run()
    expect(window.__cfBeacon).toEqual({ token: 'x' })
    go('/zh/s/sample/T')
    expect(active(window)).toBe(false)
    // 快速后退又前进：没人读取也要记住
    const quick = guarded('/pricing')
    quick.go('/s/sample/T')
    quick.go('/pricing')
    quick.run()
    expect(active(quick.window)).toBe(false)
  })
})
