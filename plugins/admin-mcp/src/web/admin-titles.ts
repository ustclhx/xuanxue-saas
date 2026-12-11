import type { AdminLocale } from '@web/features/admin/admin-locale.ts'
import { adminPageTitle } from '@web/features/admin/admin-title.ts'
import { m } from '@web/paraglide-admin/messages.js'
import type { SiteId } from '@xuanxue/config'

/** 后台布局 context 里的管理员信息（getAdminViewer）中取标题要用的两项 */
type TitleViewer = { locale: AdminLocale; site: SiteId }

/**
 * 后台页面标题（admin-charts-console 任务 5.4）：路由的 beforeLoad 经 import() 取，head 读 context。
 * beforeLoad 与 head 不按路由拆包，静态导入后台文案会进所有页面的水合脚本；本模块别处不要静态导入。
 */
export const adminTitles = {
  apiTokens: (admin: TitleViewer) =>
    adminPageTitle(m.admin_mcp_title({}, { locale: admin.locale }), admin),
  confirmations: (admin: TitleViewer) =>
    adminPageTitle(m.admin_confirm_list_title({}, { locale: admin.locale }), admin),
  confirmation: (admin: TitleViewer) =>
    adminPageTitle(m.admin_confirm_page_title({}, { locale: admin.locale }), admin),
}
