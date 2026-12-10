import type { UiAppLayout } from '@xuanxue/config'
import type { ReactElement } from 'react'
import type { WorkspacePage } from '../workspace/components.tsx'
import { SidebarLayout } from './sidebar-layout.tsx'
import { SiteLayout } from './site-layout.tsx'

export interface AppLayoutProps {
  readonly page: WorkspacePage & { chatAvailable: boolean }
  /** 侧边栏折叠状态（首屏读 cookie）；不带侧边栏的布局忽略 */
  readonly sidebarOpen: boolean
}

/**
 * 应用区布局登记表：template.config.ts 的 ui.appLayout 每个取值对应一个布局（类型要求齐全）。
 * 本项目的 topbar 是自己的 SiteLayout（站点页头），不用模板的 topbar-layout.tsx。
 * 每个布局都要有退出入口（模板的 account-menu.tsx 或页头的 features/site/account-menu.tsx），layouts.test.tsx 逐个核对。
 */
export const APP_LAYOUTS: Record<UiAppLayout, (props: AppLayoutProps) => ReactElement> = {
  sidebar: ({ page, sidebarOpen }) => <SidebarLayout page={page} defaultOpen={sidebarOpen} />,
  topbar: ({ page }) => <SiteLayout page={page} />,
}
