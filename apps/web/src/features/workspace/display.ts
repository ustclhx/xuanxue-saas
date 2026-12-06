import { m } from '../../paraglide/messages.js'
import { hasDefaultPersonalName } from './personal-name.ts'

/** 空间给用户看的名称：默认名称的个人空间按语言显示，其余照存储的名称；后台页面不经过这里 */
export function workspaceDisplayName(workspace: { name: string; isPersonal?: boolean }): string {
  return hasDefaultPersonalName(workspace) ? m.workspace_personal_name() : workspace.name
}

const ROLE_LABELS: Readonly<Record<string, () => string>> = {
  owner: m.workspace_role_owner,
  admin: m.workspace_role_admin,
  member: m.workspace_role_member,
}

/** 空间角色给用户看的名称；不认识的角色原样显示 */
export function workspaceRoleLabel(role: string): string {
  return Object.hasOwn(ROLE_LABELS, role) ? (ROLE_LABELS[role]?.() ?? role) : role
}
