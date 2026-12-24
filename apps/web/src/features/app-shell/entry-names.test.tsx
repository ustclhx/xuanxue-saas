// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { uiAppLayouts } from '@xuanxue/config'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { m } from '../../paraglide/messages.js'
import { baseLocale, locales, overwriteGetLocale } from '../../paraglide/runtime.js'
import type { Viewer } from '../workspace/viewer-store.ts'

// 「账户设置」（当前账户）与「个人资料与安全」（登录者本人）是两个页面，入口名必须一眼分得清。
// 叫法见 docs/design-system.md §6.6；项目在 nav.project.ts 登记的条目也在检查范围内。

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    params: _params,
    search: _search,
    activeOptions: _activeOptions,
    ...props
  }: Record<string, unknown>) => (
    <a {...props} href={String(to)}>
      {children as React.ReactNode}
    </a>
  ),
  // 页头菜单的链接（i18n/app-area-link.tsx）：这里只看去哪一页，不带页面语言
  createLink:
    () =>
    ({ children, to }: { children: React.ReactNode; to: string }) => <a href={to}>{children}</a>,
  Outlet: () => null,
  useHydrated: () => true,
  useLocation: ({ select }: { select: (location: unknown) => unknown }) =>
    select({ pathname: '/app/personal', publicHref: '/app/personal', searchStr: '', hash: '' }),
  useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
    select({ location: { pathname: '/app/personal' }, matches: [] }),
}))
vi.mock('../notifications/bell.tsx', () => ({ NotificationBell: () => null }))
vi.mock('../credits/daily-notice.tsx', () => ({ DailyCreditsNotice: () => null }))
vi.mock('../workspace/components.tsx', () => ({ WorkspaceSwitcher: () => null }))
vi.mock('../i18n/language-select.tsx', () => ({ LanguageControls: () => null }))
vi.mock('../theme/theme-toggle.tsx', () => ({ ThemeToggle: () => null }))
vi.mock('../auth/auth-client.ts', () => ({ signOut: vi.fn() }))
// 站点页头水合后会再核对一次访客；仍是同一个已登录用户
vi.mock('../workspace/viewer.functions.ts', () => ({
  getViewerSpaces: async (): Promise<Viewer> => ({
    signedIn: true,
    name: 'Tester',
    spaces: [{ id: 'w', name: 'Tester Team', slug: 'personal', isPersonal: true }],
  }),
}))

import { APP_LAYOUTS } from './layouts.tsx'
import './registry.ts'

Element.prototype.scrollIntoView ??= () => {}
Element.prototype.hasPointerCapture ??= () => false
Element.prototype.setPointerCapture ??= () => {}
Element.prototype.releasePointerCapture ??= () => {}
Reflect.deleteProperty(Element.prototype, 'animate')
window.matchMedia ??= ((query: string) => ({
  matches: true,
  media: query,
  addEventListener: () => {},
  removeEventListener: () => {},
})) as unknown as typeof window.matchMedia

afterEach(() => {
  cleanup()
  overwriteGetLocale(() => baseLocale)
})

const page = {
  role: 'owner',
  readOnly: false,
  planKey: null,
  multiTenant: false,
  memberCount: 1,
  spaces: [{ id: 'w', name: 'Tester Team', slug: 'personal', isPersonal: true }],
  workspace: { id: 'w', name: 'Tester Team', slug: 'personal', isPersonal: true },
  user: { name: 'Tester', email: 'tester@example.com' },
  dailyCredits: null,
} as unknown as Parameters<(typeof APP_LAYOUTS)['topbar']>[0]['page']

/** 看得到的文字与读屏软件读的名字；侧边栏条目另有一份 aria-hidden 的占位文字，不算在内 */
function entry(element: Element) {
  const visible = element.cloneNode(true) as Element
  for (const hidden of visible.querySelectorAll('[aria-hidden="true"]')) hidden.remove()
  const text = visible.textContent?.trim() ?? ''
  return {
    text,
    accessibleName: element.getAttribute('aria-label') ?? text,
    href: element.getAttribute('href'),
  }
}

/**
 * 打开个人菜单，返回导航与菜单里的全部入口。topbar 是本项目的站点页头：个人菜单是 <details>，
 * 页头另有公开页的导航（电脑与手机各一份，同名是正常的），只看应用区左侧导航。
 */
async function openEntries(layout: (typeof uiAppLayouts)[number]) {
  if (layout === 'topbar') {
    const menu = screen
      .getByLabelText(m.site_account_menu(), { selector: 'summary' })
      .closest('details')
    if (!menu) throw new Error('页头没有个人菜单')
    menu.open = true
    return [...document.querySelectorAll('aside nav a'), ...menu.querySelectorAll('a, button')]
  }
  // 侧边栏布局按需加载（layouts.tsx）
  const trigger = await screen.findByRole(
    'button',
    { name: m.app_shell_account_menu({ name: 'Tester' }) },
    { timeout: 5_000 },
  )
  const navigation = [...document.querySelectorAll('nav a')]
  act(() => trigger.focus())
  fireEvent.keyDown(trigger, { key: 'Enter' })
  await screen.findByRole('menu', {}, { timeout: 5_000 })
  return [...navigation, ...screen.getAllByRole('menuitem')]
}

describe('同一布局的导航与个人菜单没有重名入口', () => {
  for (const layout of uiAppLayouts) {
    for (const locale of locales) {
      it(`${layout} / ${locale}`, { timeout: 20_000 }, async () => {
        overwriteGetLocale(() => locale)
        const Layout = APP_LAYOUTS[layout]
        render(<Layout page={page} sidebarOpen />)
        const entries = (await openEntries(layout)).map(entry)

        // 每个设置页的入口各自显示预定的名字：两个名字互换也要失败
        for (const [href, name] of [
          ['/app/$slug/settings', m.app_workspace_settings()],
          ['/account', m.app_shell_account_settings()],
        ]) {
          const targets = entries.filter((item) => item.href === href)
          expect(targets.length, `找不到 ${href} 的入口`).toBeGreaterThan(0)
          for (const target of targets)
            expect(target).toMatchObject({ text: name, accessibleName: name })
        }

        // 看到的和读屏读到的分别查，另设 aria-label 盖不住可见的重名
        for (const kind of ['text', 'accessibleName'] as const) {
          const names = entries.map((item) => item[kind]).filter(Boolean)
          const repeated = names.filter((name, index) => names.indexOf(name) !== index)
          expect(
            repeated,
            `重名入口：${repeated.join('、')}。给其中一个换名字，叫法见 docs/design-system.md §6.6`,
          ).toEqual([])
        }
      })
    }
  }
})
