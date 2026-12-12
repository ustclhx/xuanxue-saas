import { Link } from '@tanstack/react-router'
import { type MouseEvent, useState, useSyncExternalStore } from 'react'
import { m } from '../../paraglide/messages.js'
import { getLocale, localizeHref } from '../../paraglide/runtime.js'
import { signedInHint } from '../i18n/home-locale.ts'
import { hasDefaultPersonalName } from '../workspace/personal-name.ts'
import { useViewer, type Viewer } from '../workspace/viewer-store.ts'
import { closeHeaderMenu, HeaderMenu, headerMenuItem, UserIcon } from './header-menu.tsx'

const NOOP_SUBSCRIBE = () => () => {}

/**
 * 登录入口附加回跳地址（specs/user-auth「登录后的去向」）：`here` 为当前页面的路径与查询（含语言前缀）。
 * 只在点击时调用，页面上渲染的链接始终是不带参数的登录页（specs/seo「认证页不进索引」）。
 */
export function loginWithReturn(loginHref: string, here: string): string {
  return `${loginHref}?redirect=${encodeURIComponent(here)}`
}

/**
 * 页头右上角的个人菜单。未登录：进入登录页，点击时带上当前页面；已登录：列出可进入的账户、「个人资料与安全」和「退出登录」。
 * 应用区用顶部布局（template.config.ts ui.appLayout = 'topbar'），这里是前台唯一的退出入口，电脑与手机共用。
 * 服务端只输出未登录结构，水合后再查询空间，不让会话读取阻塞营销页预渲染。
 * 会话 Cookie 是 HttpOnly，客户端读不到，因此不做前置判断：未登录时服务端直接返回，代价只是一次轻量请求。
 * 应用区布局传入 `viewer`（来自布局 loader 的登录用户与空间），服务端直接输出个人菜单，已登录用户不会先看到「登录」。
 * 登录链接的 href 固定为不带参数的登录页并加 nofollow：曾在水合后改写为 `/login?redirect=<当前页>`，
 * 爬虫渲染后每个公开页都会多出一个登录地址变体（openspec fix-seo-canonical-indexing design.md 决策 7）。
 */
export function AccountMenu({ viewer: seed }: { viewer?: Viewer | undefined }) {
  // 与工具页的档案入口共用一次读取（viewer-store.ts）；有布局访客信息时水合后仍核对，已退出就换成登录入口
  const viewer = useViewer(seed)
  // 服务端与水合阶段为 false（与服务端输出一致，避免水合错位），水合提交后立即切为 true
  const hydrated = useSyncExternalStore(
    NOOP_SUBSCRIBE,
    () => true,
    () => false,
  )
  const loginHref = localizeHref('/login', { locale: getLocale() })
  const [signingOut, setSigningOut] = useState(false)
  const [signOutFailed, setSignOutFailed] = useState(false)

  // 退出：认证客户端只在点击时加载，不进首页脚本包；成功后整页进入登录页，便于换账号重新登录
  async function signOut() {
    setSigningOut(true)
    setSignOutFailed(false)
    try {
      const { signOut: signOutClient } = await import('../auth/auth-client.ts')
      const result = await signOutClient()
      if (result.error) throw new Error(result.error.message)
      window.location.assign(loginHref)
    } catch {
      setSignOutFailed(true)
      setSigningOut(false)
    }
  }

  // 普通左键点击时带上当前页面；修饰键 / 中键打开新标签时进入不带参数的登录页
  const goLogin = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return
    event.preventDefault()
    window.location.assign(
      loginWithReturn(loginHref, `${window.location.pathname}${window.location.search}`),
    )
  }

  // 有客户端登录信号且访客信息尚未返回时，水合后以同尺寸图标占位，不渲染登录链接；
  // 水合前由首帧脚本写 data-signed-in + 样式隐藏下方带 data-sign-in-pending 的链接，首屏到水合全程不闪现登录入口
  if (viewer === null && hydrated && signedInHint())
    return (
      <span
        aria-hidden="true"
        data-account-pending=""
        className="flex min-h-11 min-w-11 items-center justify-center rounded-field text-ink-muted md:min-w-0"
      >
        <UserIcon />
      </span>
    )

  if (!viewer?.signedIn)
    return (
      <a
        href={loginHref}
        rel="nofollow"
        data-sign-in-pending={viewer === null ? '' : undefined}
        onClick={goLogin}
        aria-label={m.marketing_nav_sign_in()}
        title={m.marketing_nav_sign_in()}
        className="flex min-h-11 min-w-11 items-center justify-center rounded-field text-body text-ink-muted no-underline transition-colors hover:text-ink md:min-w-0"
      >
        {/* 手机为图标按钮，桌面为文字「登入」（refresh-visual-system-warm D7） */}
        <span className="flex md:hidden">
          <UserIcon />
        </span>
        <span className="hidden md:inline">{m.marketing_nav_sign_in()}</span>
      </a>
    )

  return (
    <HeaderMenu label={m.site_account_menu()} icon={<UserIcon />} text={m.site_account_menu()}>
      {/* 长姓名或账户名不把面板撑出手机屏幕（退出按钮会被挤出可视区）：名称限宽截断 */}
      <p className="max-w-64 truncate px-3 pt-1 pb-0.5 text-body text-ink-muted">{viewer.name}</p>
      <p className="px-3 pb-1 text-caption text-ink-subtle">{m.site_account_spaces()}</p>
      {viewer.spaces.map((space) => (
        <Link
          key={space.id}
          to="/app/$slug"
          params={{ slug: space.slug }}
          onClick={(event) => closeHeaderMenu(event.currentTarget)}
          className={headerMenuItem}
        >
          {/* 默认名称的个人账户只显示「个人账户」，不另带新文案进首页包（personal-name.ts） */}
          {hasDefaultPersonalName(space) ? (
            <span>{m.app_personal_workspace()}</span>
          ) : (
            <>
              <span className="max-w-64 truncate">{space.name}</span>
              {space.isPersonal ? (
                <span className="text-caption text-ink-subtle">{m.app_personal_workspace()}</span>
              ) : null}
            </>
          )}
        </Link>
      ))}
      <hr className="mx-3 my-1 border-line" />
      {/* 登录者本人的资料、密码与登录方式；手机与电脑共用这一个菜单 */}
      <Link
        to="/account"
        onClick={(event) => closeHeaderMenu(event.currentTarget)}
        className={headerMenuItem}
      >
        {m.app_shell_account_settings()}
      </Link>
      <button
        type="button"
        onClick={() => void signOut()}
        disabled={signingOut}
        className={`${headerMenuItem} cursor-pointer disabled:cursor-wait disabled:text-ink-muted`}
      >
        {m.app_shell_sign_out()}
      </button>
      {signOutFailed ? (
        <p role="alert" className="m-0 max-w-64 px-3 text-caption text-danger">
          {m.app_shell_sign_out_failed()}
        </p>
      ) : null}
    </HeaderMenu>
  )
}
