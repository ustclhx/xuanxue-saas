import { createFileRoute } from '@tanstack/react-router'
import { getChatAvailable } from '../../../features/ai/model-picker.functions.ts'
import { APP_LAYOUTS } from '../../../features/app-shell/layouts.tsx'
import { readSidebarOpen } from '../../../features/app-shell/sidebar-state.ts'
import { usePageAccount } from '../../../features/auth/page-account.ts'
import { useSignedInHint } from '../../../features/i18n/signed-in.ts'
import { SiteHeader } from '../../../features/marketing/site-header.tsx'
import { NotificationsProvider } from '../../../features/notifications/store.tsx'
import { siteTitle } from '../../../features/seo/site-title.ts'
import { workspaceDisplayName } from '../../../features/workspace/display.ts'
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
    return { workspacePage, chatAvailable, sidebarOpen: readSidebarOpen() }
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

function WorkspaceLayout() {
  useSignedInHint()
  const page = Route.useLoaderData()
  // 写账号设置的全局控件带上本页加载的账号（page-account.ts）
  usePageAccount(page.user.id)
  const { sidebarOpen } = Route.useRouteContext()
  const Layout = APP_LAYOUTS[templateConfig.ui.appLayout]
  // 铃铛与首页通知区共用一份通知数据与 30 秒轮询（模板 0.3.1），按空间重建
  return (
    <NotificationsProvider key={page.workspace.slug} slug={page.workspace.slug}>
      <Layout page={page} sidebarOpen={sidebarOpen} />
    </NotificationsProvider>
  )
}
