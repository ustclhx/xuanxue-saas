// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { uiAppLayouts } from '@xuanxue/config'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { m } from '../../paraglide/messages.js'
import type { Viewer } from '../workspace/viewer-store.ts'

// 每种应用区布局都要有退出登录入口：曾经只有侧边栏布局有，选顶部布局的项目前台无法退出。
// 新增布局（APP_LAYOUTS 里多一项）漏了个人菜单时，这里失败。

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to: _to,
    params: _params,
    search: _search,
    activeOptions: _activeOptions,
    activeProps: _activeProps,
    inactiveProps: _inactiveProps,
    ...props
  }: Record<string, unknown>) => (
    <a href="/" {...props}>
      {children as React.ReactNode}
    </a>
  ),
  createLink: () => () => null,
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
const auth = vi.hoisted(() => ({ signOut: vi.fn() }))
vi.mock('../auth/auth-client.ts', () => auth)

// 站点页头水合后会再核对一次访客；仍是同一个已登录用户
vi.mock('../workspace/viewer.functions.ts', () => ({
  getViewerSpaces: async (): Promise<Viewer> => ({ signedIn: true, name: 'Tester', spaces: [] }),
}))

import { APP_LAYOUTS } from './layouts.tsx'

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

// 全量单元测试并行时渲染整个布局偏慢，等待放宽到 5 秒
const WAIT = { timeout: 5_000 }

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  auth.signOut.mockReset()
})

const page = {
  role: 'owner',
  readOnly: false,
  chatAvailable: false,
  planKey: null,
  multiTenant: false,
  memberCount: 1,
  spaces: [],
  workspace: { id: 'w', name: 'Team One', slug: 'personal', isPersonal: true },
  user: { name: 'Tester', email: 'tester@example.com' },
  dailyCredits: null,
} as unknown as Parameters<(typeof APP_LAYOUTS)['topbar']>[0]['page']

/** 打开账户菜单，返回「退出登录」：topbar 是本项目的站点页头（<details> 菜单），sidebar 是模板的弹出菜单 */
async function openAccountMenu(layout: (typeof uiAppLayouts)[number]) {
  if (layout === 'topbar') {
    const summary = screen.getByLabelText(m.site_account_menu(), { selector: 'summary' })
    const menu = summary.closest('details')
    if (!menu) throw new Error('页头没有账户菜单')
    menu.open = true
    return within(menu).getByRole('button', { name: m.app_shell_sign_out() })
  }
  // 上一次的菜单在收起动画结束前仍在页面上，会被当成新打开的菜单；先等它消失
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull(), WAIT)
  // 侧边栏布局按需加载（layouts.tsx）
  const trigger = await screen.findByRole(
    'button',
    { name: m.app_shell_account_menu({ name: 'Tester' }) },
    WAIT,
  )
  act(() => trigger.focus())
  fireEvent.keyDown(trigger, { key: 'Enter' })
  await screen.findByRole('menu', {}, WAIT)
  return screen.getByRole('menuitem', { name: m.app_shell_sign_out() })
}

describe('每种应用区布局都有退出登录入口', () => {
  it('登记表覆盖 ui.appLayout 的全部取值', () => {
    expect(Object.keys(APP_LAYOUTS).sort()).toEqual([...uiAppLayouts].sort())
  })

  for (const layout of uiAppLayouts) {
    it(`${layout}：个人菜单里有「退出登录」，点了退出并进入登录页；失败时提示`, {
      timeout: 20_000,
    }, async () => {
      const Layout = APP_LAYOUTS[layout]
      const assign = vi.fn()
      // 站点页头按当前来源拼登录地址，location 要保留 origin
      vi.spyOn(window, 'location', 'get').mockReturnValue(
        Object.assign(new URL('http://localhost/app/personal'), { assign }) as unknown as Location,
      )

      auth.signOut.mockResolvedValue({ error: { message: 'down' } })
      render(<Layout page={page} sidebarOpen />)
      fireEvent.click(await openAccountMenu(layout))
      expect(await screen.findByRole('alert', {}, WAIT)).toHaveProperty(
        'textContent',
        m.app_shell_sign_out_failed(),
      )
      expect(assign).not.toHaveBeenCalled()

      auth.signOut.mockResolvedValue({ error: null })
      fireEvent.click(await openAccountMenu(layout))
      await waitFor(() => expect(assign).toHaveBeenCalledWith('/login'), WAIT)
      expect(auth.signOut).toHaveBeenCalledTimes(2)
    })
  }
})
