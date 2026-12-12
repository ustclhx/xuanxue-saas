import type { AdminLocale } from '@web/features/admin/admin-locale.ts'
import { adminPageTitle } from '@web/features/admin/admin-title.ts'
import { m } from '@web/paraglide-admin/messages.js'
import type { SiteId } from '@xuanxue/config'

/**
 * 后台作品审核页标题（admin-charts-console 任务 5.4）：路由的 beforeLoad 经 import() 取，head 读 context。
 * beforeLoad 与 head 不按路由拆包，静态导入后台文案会进所有页面的水合脚本；本模块别处不要静态导入。
 * 项目：标题带当前站点的站名（features/admin/admin-title.ts）。
 */
export const studioAdminTitle = (admin: { locale: AdminLocale; site: SiteId }) =>
  adminPageTitle(m.studio_admin_title({}, { locale: admin.locale }), admin)
