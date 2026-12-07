import { createFileRoute, Link, Outlet, useRouterState } from '@tanstack/react-router'
import { Badge, Button, Separator } from '@xuanxue/ui'
import { useEffect, useState } from 'react'
import { getAdminViewer } from '../../features/admin/admin.functions.ts'
import { ADMIN_COPY } from '../../features/admin/copy.ts'
import { getAdminNavGroups } from '../../features/admin/nav.ts'
import { siteLabel } from '../../features/admin/site-ui.tsx'
import {
  StepUpProvider,
  StepUpRescueBanner,
  StepUpVerifiedChip,
} from '../../features/admin/step-up/step-up-provider.tsx'
import { signOut as signOutClient } from '../../features/auth/auth-client.ts'
import { LanguageSelect } from '../../features/i18n/language-select.tsx'
import { useSignedInHint } from '../../features/i18n/signed-in.ts'
import { siteTitle } from '../../features/seo/site-title.ts'
import { ThemeToggle } from '../../features/theme/theme-toggle.tsx'
import { m } from '../../paraglide/messages.js'
import { getLocale, localizeHref } from '../../paraglide/runtime.js'
import { templateConfig } from '../../server/template-config.ts'

// 后台布局：守卫在 server function 中执行（requireFreshSession + admin 角色），
// 不满足时整个 /admin/** 返回 404（tasks.md 5.1）。
// 侧栏导航见 features/admin/nav.ts（add-admin-console tasks.md 1.3）。
export const Route = createFileRoute('/admin')({
  beforeLoad: async () => ({ admin: await getAdminViewer() }),
  // 顶部验证状态、救援警示与导航计数；读取失败时降级为不显示，不影响后台页面
  // loader 不在 TanStack 默认的按路由拆包范围内：导航计数经 import() 加载，避免插件 server fn 进入所有页面的入口包
  loader: async () => {
    const [stepUp, navCounts] = await Promise.all([
      // 项目（xuanxue）：验证状态也经 import() 加载，首页包预算（352,174 B）容不下静态导入的 server fn 存根
      import('../../features/admin/step-up/step-up.functions.ts')
        .then(({ getStepUpStatus }) => getStepUpStatus())
        .catch(() => null),
      import('../../features/admin/nav.ts').then(({ loadAdminNavCounts }) => loadAdminNavCounts()),
    ])
    return { stepUp, navCounts }
  },
  // head 随路由树进入所有页面的首屏脚本：只取标题这一条文案，整份文案对象留在页面组件分包
  head: ({ matches }) => ({ meta: [{ title: siteTitle(m.admin_admin(), matches) }] }),
  component: AdminLayout,
})

function AdminLayout() {
  useSignedInHint()
  const { admin } = Route.useRouteContext()
  const isLoading = useRouterState({ select: (state) => state.isLoading })
  const { stepUp, navCounts } = Route.useLoaderData()
  return (
    <StepUpProvider status={stepUp}>
      <StepUpRescueBanner />
      <div className="flex min-h-screen flex-col md:flex-row">
        {/* 外层随正文拉伸提供整列背景与分隔线，内层在桌面端吸顶，底部控件始终可见 */}
        <div className="border-b bg-muted/30 md:w-60 md:shrink-0 md:border-r md:border-b-0">
          <aside className="flex min-w-0 flex-col gap-4 p-4 md:sticky md:top-0 md:h-screen md:overflow-y-auto">
            <header className="flex flex-col gap-1">
              <h1 className="font-semibold text-title">{ADMIN_COPY.heading}</h1>
              <p className="break-all text-muted-foreground text-caption">
                {ADMIN_COPY.signedInAs} {admin.email}
              </p>
              <p className="text-muted-foreground text-caption">
                {m.admin_current_site({ site: siteLabel(admin.site) })}
              </p>
            </header>
            <nav aria-label={ADMIN_COPY.nav.label} className="flex flex-col gap-3 md:gap-4">
              {getAdminNavGroups().map((group) => (
                <div key={group.id} className="flex flex-col gap-1">
                  {group.label && (
                    <p className="px-3 font-medium text-muted-foreground text-caption">
                      {group.label}
                    </p>
                  )}
                  <ul className="flex flex-wrap gap-1 md:flex-col">
                    {group.items.map(({ label, ...link }) => {
                      const count = navCounts[link.to] ?? 0
                      return (
                        <li key={link.to}>
                          <Link
                            {...link}
                            className="flex items-center gap-2 rounded-md px-3 py-1.5 text-body hover:bg-hover"
                            activeProps={{
                              className: 'bg-active font-medium',
                              'aria-current': 'page',
                            }}
                          >
                            <span className="min-w-0 flex-1">{label}</span>
                            {count > 0 ? (
                              <Badge color="accent" size="compact">
                                {count}
                              </Badge>
                            ) : null}
                          </Link>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              ))}
            </nav>
            <div className="mt-auto flex flex-col gap-3">
              <Separator />
              <div className="flex flex-wrap items-center gap-2">
                {templateConfig.i18n.enabled && <LanguageSelect />}
                <ThemeToggle />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button asChild variant="outline" size="sm">
                  <Link to="/app">{ADMIN_COPY.backToApp}</Link>
                </Button>
                <SignOutButton />
              </div>
            </div>
          </aside>
        </div>
        <main className="min-w-0 max-w-7xl flex-1 p-4 sm:p-6">
          <div className="mb-4 flex justify-end empty:hidden">
            <StepUpVerifiedChip />
          </div>
          {isLoading && (
            <p role="status" className="mb-4 text-muted-foreground text-body">
              {m.admin_loading_page()}
            </p>
          )}
          <Outlet />
        </main>
      </div>
    </StepUpProvider>
  )
}

/** 与账号删除页一致：Better Auth 客户端登出后整页跳转到登录页，清掉所有客户端状态 */
function SignOutButton() {
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(true), [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function signOut() {
    setBusy(true)
    setError('')
    try {
      const result = await signOutClient()
      if (result.error) throw new Error(result.error.message)
      window.location.assign(localizeHref('/login', { locale: getLocale() }))
    } catch {
      setError(ADMIN_COPY.signOutFailed)
      setBusy(false)
    }
  }
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={!ready || busy}
        onClick={() => void signOut()}
      >
        {busy ? ADMIN_COPY.signingOut : ADMIN_COPY.signOut}
      </Button>
      {error && (
        <p role="alert" className="w-full text-destructive text-body">
          {error}
        </p>
      )}
    </>
  )
}
