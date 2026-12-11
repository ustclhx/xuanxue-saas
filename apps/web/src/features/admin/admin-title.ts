import type { SiteId } from '@xuanxue/config'
import { titleWithSite } from '../seo/metadata.ts'
import type { AdminLocale } from './admin-locale.ts'

/**
 * 后台页面标题带当前站点的站名（specs/seo「页面标题带站名」）。按后台语言与站点取站名，不用 seo/site-title.ts：
 * 它读站点文案运行时的语言，后台代码不能引用（check-admin-copy）。
 * 只经后台路由 beforeLoad 的 import() 加载（layout-boot.ts、插件的 admin-titles.ts）。
 */
export function adminPageTitle(
  title: string,
  { locale, site }: { locale: AdminLocale; site: SiteId },
): string {
  return titleWithSite(title, locale, site)
}
