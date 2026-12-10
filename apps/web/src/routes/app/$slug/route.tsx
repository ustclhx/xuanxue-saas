import { createFileRoute, Link, Outlet, useRouterState } from '@tanstack/react-router'
import { PageWidth } from '@xuanxue/ui/project'
import { getChatAvailable } from '../../../features/ai/model-picker.functions.ts'
import { resolveAppNav, TEMPLATE_NAV_IDS } from '../../../features/app-shell/registry.ts'
import { spaceSections } from '../../../features/app-shell/space-frame.tsx'
import { DailyCreditsNotice } from '../../../features/credits/daily-notice.tsx'
import { useSignedInHint } from '../../../features/i18n/signed-in.ts'
import { SiteHeader } from '../../../features/marketing/site-header.tsx'
import { NotificationBell } from '../../../features/notifications/bell.tsx'
import { NotificationsProvider } from '../../../features/notifications/store.tsx'
import { siteTitle } from '../../../features/seo/site-title.ts'
import { workspaceDisplayName, workspaceRoleLabel } from '../../../features/workspace/display.ts'
import { pageViewer } from '../../../features/workspace/page-viewer.ts'
import { getWorkspacePage } from '../../../features/workspace/workspace.functions.ts'
import { m } from '../../../paraglide/messages.js'
import { templateConfig } from '../../../server/template-config.ts'

export const Route = createFileRoute('/app/$slug')({
  beforeLoad: async ({ params }) => {
    const [workspacePage, chatAvailable] = await Promise.all([
      getWorkspacePage({ data: { slug: params.slug } }),
      // 对话入口只在空间有可用模型时显示；读取失败按不可用处理，不影响其他页面
      templateConfig.ai.text.enabled
        ? getChatAvailable({ data: { slug: params.slug } }).catch(() => false)
        : false,
    ])
    return { workspacePage, chatAvailable }
  },
  loader: ({ context }) => ({ ...context.workspacePage, chatAvailable: context.chatAvailable }),
  staleTime: 0,
  head: ({ loaderData, matches }) => ({
    meta: loaderData
      ? [
          {
            title: siteTitle(
              m.app_document_title({ name: workspaceDisplayName(loaderData.workspace) }),
              matches,
            ),
          },
        ]
      : [],
  }),
  component: WorkspaceLayout,
  notFoundComponent: WorkspaceNotFound,
})

/**
 * 空间不存在：渲染在布局之外，套用当前布局的应用页容器（设计规范 §6.3），唯一的 h1 为 heading-lg 半粗。
 * 带站点页头：登错账号看到「无权访问」时可以从页头账户菜单退出换号。
 */
function WorkspaceNotFound() {
  return (
    <>
      <SiteHeader />
      <main
        className={
          templateConfig.ui.appLayout === 'sidebar'
            ? 'mx-auto grid w-full max-w-6xl content-start gap-2 px-4 py-6 md:px-8'
            : 'mx-auto grid w-full max-w-4xl content-start gap-2 p-6'
        }
      >
        <h1 className="font-semibold text-heading-lg">{m.app_workspace_not_found()}</h1>
        <p>{m.app_workspace_no_access()}</p>
        <a href="/app" className="underline">
          {m.app_go_workspace()}
        </a>
      </main>
    </>
  )
}

// 导航项的激活态：当前分区用品牌色下划线与加粗标出，其余为弱化文字
const navItemClass =
  'flex min-h-11 items-center rounded-lg px-3 text-body transition-colors hover:bg-surface-2 hover:text-ink'
const activeProps = {
  className: `${navItemClass} bg-surface-2 font-semibold text-ink`,
  'aria-current': 'page' as const,
}
const inactiveProps = { className: `${navItemClass} text-ink-muted` }

function WorkspaceLayout() {
  useSignedInHint()
  const page = Route.useLoaderData()
  const { slug } = Route.useParams()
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
  // 铃铛与首页通知区共用一份通知数据与 30 秒轮询（模板 0.3.1），按空间重建
  return (
    <NotificationsProvider key={page.workspace.slug} slug={page.workspace.slug}>
      <div className="flex min-h-svh flex-col bg-background text-foreground">
        {/* 打印只输出页面正文：站点页头（含帐户菜单）与左侧空间摘要、导航不进入打印，
            避免报告 PDF 带出空间名、帐户名与邮箱。contents 让屏幕上的布局与粘性页头保持原样 */}
        <div className="contents print:hidden">
          <SiteHeader viewer={pageViewer(page)} />
        </div>
        <PageWidth className="flex flex-1 flex-col gap-8 py-8 lg:flex-row lg:items-start">
          <aside className="grid content-start gap-6 lg:w-58 lg:shrink-0 print:hidden">
            <section
              aria-labelledby="space-summary"
              className="grid gap-2 rounded-xl bg-surface p-4"
            >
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
    </NotificationsProvider>
  )
}
