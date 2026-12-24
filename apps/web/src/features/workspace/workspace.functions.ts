import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { requireFreshSession } from '@xuanxue/auth'
import { AppError } from '@xuanxue/shared'
import { loginRedirect } from '../../server/login-redirect.server.ts'
import { withWorkspace } from '../../server/middleware.ts'
import { getWebRuntime } from '../../server/runtime.ts'
import { templateConfig } from '../../server/template-config.ts'
import {
  recipientInvitation,
  resolveWorkspacePlan,
  userWorkspaces,
  workspaceInvitations,
  workspaceMembers,
} from '../../server/workspace-data.ts'
import { checkDailyWithin } from '../billing/signup-settle.server.ts'
import { invitationSearch } from './invitation-search.ts'

export const getWorkspacePage = createServerFn({ method: 'GET' })
  .middleware([withWorkspace])
  .handler(async ({ context }) => {
    const { db, workspace, member, workspaceReadOnly, signIn } = context
    const { auth, cache, background } = getWebRuntime()
    const { user, session } = await requireFreshSession({
      auth,
      db,
      headers: getRequest().headers,
    })
    const { daily, arrival } = await checkDailyWithin(signIn, background, {
      db,
      cache,
      user,
      session,
      enabled: templateConfig.credits.enabled && templateConfig.credits.dailyEnabled,
    })
    const members = await workspaceMembers(db, workspace.id)
    const canManage =
      !workspace.isPersonal &&
      !workspaceReadOnly &&
      (member.role === 'owner' || member.role === 'admin')
    return {
      dailyCredits: daily,
      /** 刚登录、积分还在到账：布局稍后重新读取，余额显示等待 */
      creditsPending: arrival === 'pending',
      user: { id: user.id, name: user.name, email: user.email },
      workspace: {
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
        isPersonal: workspace.isPersonal,
      },
      role: member.role,
      readOnly: workspaceReadOnly,
      canManage,
      multiTenant: templateConfig.tenancy.multiTenant,
      spaces: templateConfig.tenancy.multiTenant ? await userWorkspaces(db, user.id) : [],
      members,
      invitations:
        !workspace.isPersonal && (member.role === 'owner' || member.role === 'admin')
          ? await workspaceInvitations(db, workspace.id)
          : [],
      memberCount: members.length,
      ...(await resolveWorkspacePlan(workspace.id, db.$client)),
    }
  })

export const getInvitationPage = createServerFn({ method: 'GET' })
  .validator(invitationSearch)
  .handler(async ({ data }) => {
    if (!data.id)
      return {
        error: 'INVITATION_INVALID',
        multiTenant: templateConfig.tenancy.multiTenant,
      } as const
    const { db } = getWebRuntime()
    try {
      const { user } = await requireFreshSession({
        auth: getWebRuntime().auth,
        db,
        headers: getRequest().headers,
      })
      return {
        ...(await recipientInvitation(
          db,
          data.id,
          user.email,
          user.emailVerified,
          getWebRuntime().site,
        )),
        multiTenant: templateConfig.tenancy.multiTenant,
      }
    } catch (error) {
      if (error instanceof AppError) throw loginRedirect(`/accept-invitation?id=${data.id}`)
      throw error
    }
  })
