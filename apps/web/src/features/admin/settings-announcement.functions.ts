import { createServerFn } from '@tanstack/react-start'
import { dbSettingStore, getSetting } from '@xuanxue/db'
import { log } from '@xuanxue/shared/log'
import { withDeadline } from '../../server/deadline.ts'
import { getWebRuntime } from '../../server/runtime.ts'

// 公开入口只返回公告，不暴露后台其余设置。
// 公告不是关键内容：读取失败（数据库不可达、构建期预渲染没有数据库）时按「无公告」处理，
// 不能让根布局的 loader 失败而导致所有页面 500（营销页须在数据库停止时仍可访问）。
// 先读已有的设置缓存；缓存未命中且数据库挂起时，到截止时间即按「无公告」返回，首屏不等。
export const getAnnouncement = createServerFn({ method: 'GET' }).handler(async () => {
  try {
    const runtime = getWebRuntime()
    return await withDeadline(
      getSetting({ store: dbSettingStore(runtime.db), cache: runtime.cache }, 'site.announcement'),
      'site.announcement',
    )
  } catch (error) {
    log.warn('site.announcement_read_failed', { error })
    return ''
  }
})
