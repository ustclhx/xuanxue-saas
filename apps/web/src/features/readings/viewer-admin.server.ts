import { getRequest } from '@tanstack/react-start/server'
import { getWebRuntime } from '../../server/runtime.ts'
import { isPlatformAdmin } from '../admin/guard.ts'
import { readRequestSession } from '../i18n/session.server.ts'

/** 平台管理员可在 `enabled` 关闭时实测详批；未登录或读取失败一律视为非管理员。 */
export async function viewerIsPlatformAdmin(): Promise<boolean> {
  const { db, auth } = getWebRuntime()
  try {
    const { user } = await readRequestSession({ auth, db, headers: getRequest().headers })
    return isPlatformAdmin(user.role)
  } catch {
    return false
  }
}
