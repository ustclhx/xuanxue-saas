import { createServerFn } from '@tanstack/react-start'
import { getRequest, setResponseHeader } from '@tanstack/react-start/server'
import { AppError } from '@xuanxue/shared'
import { getWebRuntime } from '../../server/runtime.ts'
import { templateConfig } from '../../server/template-config.ts'
import { userWorkspaces } from '../../server/workspace-data.ts'
import { readRequestSession } from '../i18n/session.server.ts'

/**
 * 页头账户菜单使用的当前访客信息（specs/workspace-tenancy「空间入口」）。
 * 未登录返回 `signedIn: false`；个人空间排在最前；多租户关闭时只保留个人空间。
 * 只读取会话与成员关系，不改变会话中的活跃空间；响应一律 `private, no-store`。
 */
export const getViewerSpaces = createServerFn({ method: 'GET' }).handler(async () => {
  // 响应带登录状态（姓名、空间），从公开页发起时不经过应用区的禁止缓存分支：所有结果都不进共享缓存
  setResponseHeader('cache-control', 'private, no-store')
  const runtime = getWebRuntime()
  try {
    const { user } = await readRequestSession({
      auth: runtime.auth,
      db: runtime.db,
      headers: getRequest().headers,
    })
    const spaces = (await userWorkspaces(runtime.db, user.id))
      .filter((space) => templateConfig.tenancy.multiTenant || space.isPersonal)
      .sort((a, b) => Number(b.isPersonal) - Number(a.isPersonal))
    return { signedIn: true as const, userId: user.id, name: user.name, spaces }
  } catch (error) {
    if (error instanceof AppError && [401, 403].includes(error.status))
      return { signedIn: false as const, name: '', spaces: [] }
    throw error
  }
})
