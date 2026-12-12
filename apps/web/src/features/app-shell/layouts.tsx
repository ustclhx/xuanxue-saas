import type { UiAppLayout } from '@xuanxue/config'
import { lazy, type ReactElement, Suspense } from 'react'
import type { WorkspacePage } from '../workspace/components.tsx'
import { SiteLayout } from './site-layout.tsx'

// 本项目不用侧边栏布局：按需加载，应用区每页都不多下载它（约 15 KB，另有弹层组件）
const SidebarLayout = lazy(() =>
  import('./sidebar-layout.tsx').then((module) => ({ default: module.SidebarLayout })),
)

export interface AppLayoutProps {
  readonly page: WorkspacePage & { chatAvailable: boolean }
  /** 侧边栏折叠状态（首屏读 cookie）；不带侧边栏的布局忽略 */
  readonly sidebarOpen: boolean
}

/**
 * 应用区布局登记表：template.config.ts 的 ui.appLayout 每个取值对应一个布局（类型要求齐全）。
 * 本项目的 topbar 是自己的 SiteLayout（站点页头），不用模板的 topbar-layout.tsx。
 * 每个布局都要有退出入口（个人菜单 account-menu.tsx 或页头的 features/site/account-menu.tsx），layouts.test.tsx 逐个核对。
 */
export const APP_LAYOUTS: Record<UiAppLayout, (props: AppLayoutProps) => ReactElement> = {
  sidebar: ({ page, sidebarOpen }) => (
    <Suspense>
      <SidebarLayout page={page} defaultOpen={sidebarOpen} />
    </Suspense>
  ),
  topbar: ({ page }) => <SiteLayout page={page} />,
}
