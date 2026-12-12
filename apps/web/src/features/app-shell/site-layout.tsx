import { Link, Outlet, useRouterState } from '@tanstack/react-router'
import { PageWidth } from '@xuanxue/ui/project'
import { m } from '../../paraglide/messages.js'
import { templateConfig } from '../../server/template-config.ts'
import { DailyCreditsNotice } from '../credits/daily-notice.tsx'
import { SiteHeader } from '../marketing/site-header.tsx'
import { NotificationBell } from '../notifications/bell.tsx'
import type { WorkspacePage } from '../workspace/components.tsx'
import { workspaceDisplayName } from '../workspace/display.ts'
import { workspaceRoleLabel } from '../workspace/labels.ts'
import { pageViewer } from '../workspace/page-viewer.ts'
import { resolveAppNav, TEMPLATE_NAV_IDS } from './registry.ts'
import { spaceSections } from './space-frame.tsx'

// 导航项的激活态：当前分区用品牌色下划线与加粗标出，其余为弱化文字
const navItemClass =
  'flex min-h-11 items-center rounded-lg px-3 text-body transition-colors hover:bg-surface-2 hover:text-ink'
const activeProps = {
  className: `${navItemClass} bg-surface-2 font-semibold text-ink`,
  'aria-current': 'page' as const,
}
const inactiveProps = { className: `${navItemClass} text-ink-muted` }

/**
 * 本项目的应用区布局（ui.appLayout: 'topbar'）：与公开页、帐户页同一个站点页头，左侧是空间摘要与导航。
 * 「退出登录」在页头账户菜单里（features/site/account-menu.tsx，经 auth-client.ts 的 signOut()），
 * 登记在 layouts.tsx，由 layouts.test.tsx 核对退出入口。
 */
export function SiteLayout({ page }: { page: WorkspacePage & { chatAvailable: boolean } }) {
  const { slug } = page.workspace
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const canManageKeys = page.role === 'owner' || page.role === 'admin'
  const sections = spaceSections({
    billing: templateConfig.billing.enabled,
    credits: templateConfig.credits.enabled,
    textAi: templateConfig.ai.text.enabled,
    chatAvailable: page.chatAvailable,
    mediaAi: Boolean(templateConfig.ai.image || templateConfig.ai.video),
    publicApi: templateConfig.features.publicApi,
    canManageKeys,
  })
  // 项目经 nav.project.ts 登记的条目（如出生档案）排在「我的报告」之后；模板条目已由下面的固定链接渲染
  const projectItems = resolveAppNav({
    role: page.role,
    readOnly: page.readOnly,
    isPersonal: page.workspace.isPersonal,
  })
    .flatMap((group) => group.items)
    .filter((item) => !(TEMPLATE_NAV_IDS as readonly string[]).includes(item.id))
  return (
    <div className="flex min-h-svh flex-col bg-background text-foreground">
      {/* 打印只输出页面正文：站点页头（含帐户菜单）与左侧空间摘要、导航不进入打印，
          避免报告 PDF 带出空间名、帐户名与邮箱。contents 让屏幕上的布局与粘性页头保持原样 */}
      <div className="contents print:hidden">
        <SiteHeader viewer={pageViewer(page)} />
      </div>
      <PageWidth className="flex flex-1 flex-col gap-8 py-8 lg:flex-row lg:items-start">
        <aside className="grid content-start gap-6 lg:w-58 lg:shrink-0 print:hidden">
          <section aria-labelledby="space-summary" className="grid gap-2 rounded-xl bg-surface p-4">
            <div className="flex items-start justify-between gap-2">
              <h2
                id="space-summary"
                data-testid="workspace-name"
                className="m-0 min-w-0 break-words font-semibold text-ink text-title"
              >
                {workspaceDisplayName(page.workspace)}
              </h2>
              <NotificationBell />
            </div>
            <p className="m-0 text-ink-subtle text-body">
              {page.workspace.isPersonal ? m.app_personal_workspace() : m.app_team_workspace()}
              {' · '}
              {m.app_role({ role: workspaceRoleLabel(page.role) })}
            </p>
            <p data-testid="current-user" className="m-0 break-all text-ink-muted text-body">
              {page.user.name} ({page.user.email})
            </p>
            {page.readOnly ? (
              <p role="status" className="m-0 text-ink-muted text-body">
                {m.app_readonly()}
              </p>
            ) : null}
            <DailyCreditsNotice result={page.dailyCredits} pathname={pathname} />
          </section>
          <nav aria-label={m.app_nav_label()} className="grid gap-1">
            <Link
              to="/app/$slug"
              params={{ slug }}
              activeOptions={{ exact: true }}
              activeProps={activeProps}
              inactiveProps={inactiveProps}
            >
              {m.app_nav_overview()}
            </Link>
            {sections.readings ? (
              <Link
                to="/app/$slug/readings"
                params={{ slug }}
                activeProps={activeProps}
                inactiveProps={inactiveProps}
              >
                {m.readings_list_title()}
              </Link>
            ) : null}
            {projectItems.map((item) => (
              <Link
                key={item.id}
                to={item.to as '/app/$slug'}
                params={{ slug }}
                {...(item.search && { search: item.search as never })}
                activeOptions={{ exact: item.exact === true }}
                activeProps={activeProps}
                inactiveProps={inactiveProps}
              >
                {item.label()}
              </Link>
            ))}
            {sections.chat ? (
              <Link
                to="/app/$slug/chat"
                params={{ slug }}
                activeProps={activeProps}
                inactiveProps={inactiveProps}
              >
                {m.app_chat()}
              </Link>
            ) : null}
            {/* 媒体任务与生成入口由 media 插件的 appNav 提供（模板 0.9.0），本项目未启用 */}
            {sections.usage ? (
              <Link
                to="/app/$slug/usage"
                params={{ slug }}
                activeProps={activeProps}
                inactiveProps={inactiveProps}
              >
                {m.app_usage()}
              </Link>
            ) : null}
            {sections.billing ? (
              <Link
                to="/app/$slug/billing"
                params={{ slug }}
                activeProps={activeProps}
                inactiveProps={inactiveProps}
              >
                {m.app_billing()}
              </Link>
            ) : null}
            {sections.apiKeys ? (
              <Link
                to="/app/$slug/api-keys"
                search={{ page: 0 }}
                params={{ slug }}
                activeProps={activeProps}
                inactiveProps={inactiveProps}
              >
                API Keys
              </Link>
            ) : null}
            <Link
              to="/app/$slug/settings"
              params={{ slug }}
              activeProps={activeProps}
              inactiveProps={inactiveProps}
            >
              {m.app_workspace_settings()}
            </Link>
          </nav>
        </aside>
        <main id="main" className="min-w-0 flex-1">
          <Outlet />
        </main>
      </PageWidth>
    </div>
  )
}
