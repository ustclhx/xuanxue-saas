import { PERSONAL_WORKSPACE_NAME } from '@xuanxue/auth/personal-workspace-name'

/** 个人空间仍是注册时的默认名称（用户没改过）：显示时换成本地化名称，存储值不变 */
export function hasDefaultPersonalName(workspace: { name: string; isPersonal?: boolean }): boolean {
  return workspace.isPersonal === true && workspace.name === PERSONAL_WORKSPACE_NAME
}
