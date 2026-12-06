import { createServerFn } from '@tanstack/react-start'
import { getRequest, setResponseHeader } from '@tanstack/react-start/server'
import { AppError } from '@xuanxue/shared'
import { getWebRuntime } from '../../server/runtime.ts'
import { templateConfig } from '../../server/template-config.ts'
import { userWorkspaces } from '../../server/workspace-data.ts'
import { appAreaLocaleCookie } from '../i18n/request.server.ts'
import { readRequestSession } from '../i18n/session.server.ts'

/**
 * 页头账户菜单使用的当前访客信息（specs/workspace-tenancy「空间入口」）。
 * 未登录返回 `signedIn: false`；个人空间排在最前；多租户关闭时只保留个人空间。
 * 只读取会话与成员关系，不改变会话中的活跃空间；顺带把语言 Cookie 设成进入应用区后的语言（appAreaLocaleCookie）。
 */
export const getViewerSpaces = createServerFn({ method: 'GET' }).handler(async () => {
  const runtime = getWebRuntime()
  try {
    const request = getRequest()
    const { user } = await readRequestSession({
      auth: runtime.auth,
      db: runtime.db,
      headers: request.headers,
    })
    // 点进应用区的客户端跳转按语言 Cookie 渲染：提前写好，跳转中顶栏不闪英文（request.server.ts）
    const cookie = appAreaLocaleCookie(user.locale, request)
    if (cookie) setResponseHeader('set-cookie', cookie)
    const spaces = (await userWorkspaces(runtime.db, user.id))
      .filter((space) => templateConfig.tenancy.multiTenant || space.isPersonal)
      .sort((a, b) => Number(b.isPersonal) - Number(a.isPersonal))
    return { signedIn: true as const, name: user.name, spaces }
  } catch (error) {
    if (error instanceof AppError && [401, 403].includes(error.status))
      return { signedIn: false as const, name: '', spaces: [] }
    throw error
  }
})
