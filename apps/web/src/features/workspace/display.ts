import { m } from '../../paraglide/messages.js'
import { hasDefaultPersonalName } from './personal-name.ts'

/** 账户给用户看的名称：默认名称的个人账户按语言显示，其余照存储的名称；后台页面不经过这里 */
export function workspaceDisplayName(workspace: { name: string; isPersonal?: boolean }): string {
  return hasDefaultPersonalName(workspace) ? m.workspace_personal_name() : workspace.name
}
