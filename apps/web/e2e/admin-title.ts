import type { SiteId } from '@xuanxue/config'
import { adminPageTitle } from '../src/features/admin/admin-title.ts'
import { adminMessage } from './fixtures.ts'

/**
 * 后台页面的标签页标题：后台文案按文案键取值，再按产品同一个函数带上站名（features/admin/admin-title.ts，
 * 超过显示宽度上限时不加）。本地 localhost 不是登记的站点，后台按西方站。
 */
export function adminTitle(key: string, locale: 'en' | 'zh' = 'en', site: SiteId = 'west') {
  return adminPageTitle(adminMessage(key, locale), { locale, site })
}
