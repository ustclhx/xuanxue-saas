// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// openspec fix-seo-canonical-indexing 3.2：公开页面的页头登录链接不随页面变化，
// 回跳地址只在点击时附加，避免每个公开页都生成一个可抓取的 `/login?redirect=…` 变体。
const state = vi.hoisted(() => ({ locale: 'en' }))
vi.mock('../../paraglide/runtime.js', async (original) => {
  const actual = await original<typeof import('../../paraglide/runtime.js')>()
  return { ...actual, getLocale: () => state.locale }
})
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/app">{children}</a>,
}))
const viewer = vi.hoisted(() => ({ getViewerSpaces: vi.fn() }))
vi.mock('../workspace/viewer.functions.ts', () => viewer)

const { AccountMenu, loginWithReturn } = await import('./account-menu.tsx')
const { pageViewer } = await import('../workspace/page-viewer.ts')
const { loadViewer, resetViewer, useViewer } = await import('../workspace/viewer-store.ts')
const { m } = await import('../../paraglide/messages.js')

describe('页头登录入口', () => {
  it.each([
    ['en', '/login'],
    ['zh-Hant', '/zh-hant/login'],
    ['ko', '/ko/login'],
  ])('%s 页面渲染不带查询参数、带 nofollow 的登录链接', (locale, href) => {
    state.locale = locale
    const html = renderToString(<AccountMenu />)
    expect(html).toContain(`href="${href}"`)
    expect(html).toContain('rel="nofollow"')
    expect(html).not.toContain('redirect')
  })

  it('点击时附加当前页面（含语言前缀与查询）作为回跳地址', () => {
    expect(loginWithReturn('/login', '/tarot')).toBe('/login?redirect=%2Ftarot')
    expect(loginWithReturn('/ko/login', '/ko/pricing?ref=nav')).toBe(
      '/ko/login?redirect=%2Fko%2Fpricing%3Fref%3Dnav',
    )
  })
})

describe('应用区页头的账户菜单', () => {
  const personal = { id: 'p', name: 'Personal', slug: 'u-1', isPersonal: true }
  const team = { id: 't', name: 'Team', slug: 'team', isPersonal: false }

  it('布局传入已登录访客时，服务端直接输出账户菜单，不出现登录链接，也不另发请求', () => {
    state.locale = 'ja'
    const html = renderToString(
      <AccountMenu
        viewer={pageViewer({
          user: { name: 'East' },
          workspace: personal,
          multiTenant: false,
          spaces: [],
        })}
      />,
    )
    expect(html).toContain('<details')
    expect(html).toContain('East')
    expect(html).not.toContain('login')
    expect(viewer.getViewerSpaces).not.toHaveBeenCalled()
  })

  it('访客信息与 getViewerSpaces 一致：多租户关闭只有个人空间，开启时个人空间排在最前', () => {
    expect(
      pageViewer({ user: { name: 'A' }, workspace: personal, multiTenant: false, spaces: [] }),
    ).toEqual({ signedIn: true, name: 'A', spaces: [personal] })
    expect(
      pageViewer({
        user: { name: 'A' },
        workspace: team,
        multiTenant: true,
        spaces: [team, personal],
      }).spaces,
    ).toEqual([personal, team])
  })

  it('水合后照常核对一次会话：已退出或失效时换成登录入口，仍登录时保持账户菜单', async () => {
    state.locale = 'en'
    const seed = pageViewer({
      user: { name: 'East' },
      workspace: personal,
      multiTenant: false,
      spaces: [],
    })
    for (const [answer, signedIn] of [
      [{ signedIn: false, name: '', spaces: [] }, false],
      [seed, true],
    ] as const) {
      resetViewer()
      viewer.getViewerSpaces.mockResolvedValueOnce(answer)
      const { container } = render(<AccountMenu viewer={seed} />)
      await waitFor(() => expect(viewer.getViewerSpaces).toHaveBeenCalled())
      if (signedIn) {
        await Promise.resolve()
        expect(container.querySelector('details')).not.toBeNull()
      } else {
        await waitFor(() => expect(screen.getByRole('link', { name: 'Sign in' })).toBeTruthy())
        expect(container.querySelector('details')).toBeNull()
      }
      cleanup()
      viewer.getViewerSpaces.mockClear()
    }
  })

  it('读取失败不覆盖服务端已确认的登录状态；无 seed 时先显示登录入口，之后读取成功就地换成账户菜单', async () => {
    state.locale = 'en'
    const seed = pageViewer({
      user: { name: 'Viewer A' },
      workspace: personal,
      multiTenant: false,
      spaces: [],
    })
    // 有 seed：失败后仍是账户菜单
    resetViewer()
    viewer.getViewerSpaces.mockRejectedValueOnce(new Error('500'))
    const seeded = render(<AccountMenu viewer={seed} />)
    await waitFor(() => expect(viewer.getViewerSpaces).toHaveBeenCalled())
    // 等失败结果落到界面上再断言
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(seeded.container.querySelector('details')).not.toBeNull()
    cleanup()
    viewer.getViewerSpaces.mockClear()

    // 无 seed：失败按未登录显示；同一界面在后续读取成功后换成账户菜单，不必刷新或重新挂载
    resetViewer()
    viewer.getViewerSpaces.mockResolvedValueOnce(undefined)
    const { container } = render(<AccountMenu />)
    await waitFor(() =>
      expect(screen.getByRole('link', { name: m.marketing_nav_sign_in() })).toBeTruthy(),
    )
    viewer.getViewerSpaces.mockResolvedValueOnce(seed)
    await loadViewer()
    await waitFor(() => expect(container.querySelector('details')).not.toBeNull())
    cleanup()
    viewer.getViewerSpaces.mockClear()
  })

  it('所有入口共用一个 store：页头带账号 A 的初始信息，读到账号 B 后页头与档案入口都显示 B', async () => {
    state.locale = 'en'
    const accountA = pageViewer({
      user: { name: 'Viewer A' },
      workspace: personal,
      multiTenant: false,
      spaces: [],
    })
    const accountB = { signedIn: true as const, name: 'Viewer B', spaces: [team] }
    // 档案入口（profile-bar.tsx）同样经 useViewer() 读，不带初始信息
    function ProfileEntry() {
      const current = useViewer()
      return <output data-testid="profile-entry">{current?.signedIn ? current.name : ''}</output>
    }
    resetViewer()
    viewer.getViewerSpaces.mockResolvedValueOnce(accountB)
    const { container } = render(
      <>
        <AccountMenu viewer={accountA} />
        <ProfileEntry />
      </>,
    )
    await waitFor(() => expect(screen.getByTestId('profile-entry').textContent).toBe('Viewer B'))
    expect(container.querySelector('details')?.textContent).toContain('Viewer B')
    expect(container.querySelector('details')?.textContent).not.toContain('Viewer A')

    // 之后读到已退出：两处都清除登录态
    resetViewer()
    viewer.getViewerSpaces.mockResolvedValueOnce({ signedIn: false, name: '', spaces: [] })
    await act(() => loadViewer())
    await waitFor(() => expect(container.querySelector('details')).toBeNull())
    expect(screen.getByTestId('profile-entry').textContent).toBe('')
    cleanup()
    viewer.getViewerSpaces.mockClear()
  })

  it('store 残留登录前的未登录缓存时，新路由传入已登录 seed 立即切换为账户菜单并重新核对', async () => {
    state.locale = 'en'
    resetViewer()
    viewer.getViewerSpaces.mockResolvedValueOnce({ signedIn: false, name: '', spaces: [] })
    await loadViewer()
    expect(viewer.getViewerSpaces).toHaveBeenCalledTimes(1)

    const seed = pageViewer({
      user: { id: 'u-1', name: 'Signed In User' },
      workspace: personal,
      multiTenant: false,
      spaces: [],
    })
    viewer.getViewerSpaces.mockResolvedValueOnce(seed)
    const { container } = render(<AccountMenu viewer={seed} />)
    await waitFor(() => expect(container.querySelector('details')).not.toBeNull())
    expect(container.querySelector('details')?.textContent).toContain('Signed In User')
    expect(screen.queryByRole('link', { name: m.marketing_nav_sign_in() })).toBeNull()
    expect(viewer.getViewerSpaces).toHaveBeenCalledTimes(2)
    cleanup()
    viewer.getViewerSpaces.mockClear()
  })

  it('已核对为退出后，父组件用内容相同的新 seed 对象重渲染不会把登录入口改回旧账户菜单', async () => {
    state.locale = 'en'
    resetViewer()
    const makeSeed = () =>
      pageViewer({
        user: { id: 'u-1', name: 'Viewer C' },
        workspace: personal,
        multiTenant: false,
        spaces: [],
      })
    viewer.getViewerSpaces.mockResolvedValueOnce({ signedIn: false, name: '', spaces: [] })
    const { container, rerender } = render(<AccountMenu viewer={makeSeed()} />)
    await waitFor(() =>
      expect(screen.getByRole('link', { name: m.marketing_nav_sign_in() })).toBeTruthy(),
    )
    expect(container.querySelector('details')).toBeNull()

    // 父组件重渲染传入新引用的同一份 seed，不应覆盖已核对的退出态，也不再发请求
    rerender(<AccountMenu viewer={makeSeed()} />)
    await act(async () => {})
    expect(screen.getByRole('link', { name: m.marketing_nav_sign_in() })).toBeTruthy()
    expect(container.querySelector('details')).toBeNull()
    expect(viewer.getViewerSpaces).toHaveBeenCalledTimes(1)
    cleanup()
    viewer.getViewerSpaces.mockClear()
  })

  it('往返缓存（bfcache）恢复页面时重新核对会话，登录前的「登录」入口更新为账户菜单', async () => {
    state.locale = 'en'
    resetViewer()
    viewer.getViewerSpaces.mockResolvedValueOnce({ signedIn: false, name: '', spaces: [] })
    const { container } = render(<AccountMenu />)
    await waitFor(() =>
      expect(screen.getByRole('link', { name: m.marketing_nav_sign_in() })).toBeTruthy(),
    )

    const signedIn = {
      signedIn: true as const,
      userId: 'u-2',
      name: 'Back User',
      spaces: [personal],
    }
    viewer.getViewerSpaces.mockResolvedValueOnce(signedIn)
    await act(async () => {
      const event = new Event('pageshow')
      Object.defineProperty(event, 'persisted', { value: true })
      window.dispatchEvent(event)
    })
    await waitFor(() => expect(container.querySelector('details')).not.toBeNull())
    expect(container.querySelector('details')?.textContent).toContain('Back User')
    expect(viewer.getViewerSpaces).toHaveBeenCalledTimes(2)
    cleanup()
    viewer.getViewerSpaces.mockClear()
  })
})
