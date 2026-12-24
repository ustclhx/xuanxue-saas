import { notFound } from '@tanstack/react-router'
import { createMiddleware } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { ACCOUNT_SWITCHED, type FreshSession, requireFreshSession } from '@xuanxue/auth'
import type { Database } from '@xuanxue/db'
import {
  type EntitlementRequirement,
  getEntitlements,
  requireEntitlement,
} from '@xuanxue/entitlements'
import { AppError } from '@xuanxue/shared'
import { z } from 'zod'
import { assertRealSession } from '../features/admin/impersonation.ts'
import { isLoginRedirect } from '../features/auth/session-end.ts'
import { NOT_RECENT, settleRecentSignIn } from '../features/billing/signup-settle.server.ts'
import { readRequestSession } from '../features/i18n/session.server.ts'
import { accountSwitched } from './account-user.ts'
import { requireFeature } from './feature-gates.ts'
import { appPageReturnTo, buyReturnTo, loginRedirect } from './login-redirect.server.ts'
import { getWebRuntime } from './runtime.ts'
import { templateConfig } from './template-config.ts'
import { resolveDefaultWorkspace, resolveWorkspaceBySlug } from './workspace-context.ts'

/**
 * 服务端入口的中间件链（design.md 决策 6）：`withSession → withWorkspace → withEntitlement → handler`。
 * `withEntitlement` 继承 `withWorkspace`，成员关系仍在每次请求时读取。
 *
 * 用法：在 server function 上 `.middleware([withWorkspace])`，handler 的 `context` 中即有
 * `{ db, user, session, workspace, member }`；`withWorkspace` 已包含 `withSession`。
 */

function rejectSession(error: unknown): never {
  if (error instanceof AppError && (error.status === 401 || error.status === 403))
    // 封禁只在提交（POST）时标出来：页面上的按钮据此显示封禁提示（features/auth/session-end.ts），打开页面照旧
    throw loginRedirect(appPageReturnTo(), {
      banned: error.status === 403 && getRequest().method === 'POST',
    })
  throw error
}

/**
 * 读取会话并注入 `{ db, user, session }`；未登录经 loginRedirect 转到本站、访客所在语言的登录页。
 * 应用页面按数据库校验有效会话与封禁，防止删号后的缓存 Cookie 触发个人空间补建。
 * Better Auth 的普通会话接口仍使用 Cookie / KV 缓存；空间成员身份由 `withWorkspace` 查库。
 */
export const withSession = createMiddleware({ type: 'function' }).server(async ({ next }) => {
  const { db, auth } = getWebRuntime()
  let result: FreshSession
  try {
    result = await readRequestSession({
      auth,
      db,
      headers: getRequest().headers,
    })
  } catch (error) {
    rejectSession(error)
  }
  return next({ context: { db, user: result.user, session: result.session } })
})

/**
 * `/app` 购买入口（routes/app/index.tsx）：放在 withWorkspace 之前，未登录时把会话中间件的登录跳转换成带回跳的
 * 同一跳转，登录后回到 `/app?buy=…` 继续结账。`buy`、`returnTo` 来自服务端函数参数，由 buyReturnTo 再校验。
 */
export const withBuyLoginReturn = createMiddleware({ type: 'function' }).server(
  async ({ next, data }) => {
    try {
      return await next()
    } catch (error) {
      const back = isLoginRedirect(error) ? buyReturnTo(data) : undefined
      if (back) throw loginRedirect(back)
      throw error
    }
  },
)

/** 计费等敏感操作必须是真实登录；普通页面仍可供模拟排查。 */
export const withRealSession = createMiddleware({ type: 'function' })
  .middleware([withSession])
  .server(async ({ context, next }) => {
    // 敏感入口独立实时校验，不复用语言 / 只读页面缓存。
    const fresh = await requireFreshSession({
      auth: getWebRuntime().auth,
      db: context.db,
      headers: getRequest().headers,
    }).catch(rejectSession)
    assertRealSession(fresh.session)
    return next({ context: fresh })
  })

/**
 * 写当前用户自己的空间、又会留在旧页面上的入口：入参 `accountUserId` 是页面加载时的用户，与当前会话不一致
 * （另一标签页换了账号）时 409 拒绝。放在 withWorkspace 之前：旧页面带的是原账号的空间，否则先得到「不存在」。
 * 抛出的错误到浏览器只剩 message，所以 message 就是错误码，由 sessionEndMessage 换成账号已切换的提示。
 */
export const withAccountUser = createMiddleware({ type: 'function' })
  .middleware([withSession])
  .validator(z.looseObject({ accountUserId: z.string().min(1).optional() }))
  .server(async ({ next, data, context }) => {
    if (data.accountUserId !== undefined && accountSwitched(context.user.id, data.accountUserId))
      throw new AppError(ACCOUNT_SWITCHED, ACCOUNT_SWITCHED, { status: 409 })
    return next()
  })

/** server function 的输入来自客户端，按形状校验；是否有权访问由下方查库判断 */
// Preserve action fields until the server function validates its full input.
const workspaceInput = z.looseObject({
  /** URL 中的 `$slug`；省略时解析 `/app` 的默认空间（活跃空间 → 个人空间） */
  slug: z.string().min(1).max(64).optional(),
})

/**
 * 解析当前空间并注入 `{ workspace, member }`（docs/04-auth-and-tenancy.md §3「当前空间的解析」）。
 * 成员身份每次请求查库，不使用会话缓存中的空间信息；空间不存在、已删除或不是成员一律 404，
 * 跨空间访问与访问不存在的空间不可区分。
 */
export const withWorkspace = createMiddleware({ type: 'function' })
  .middleware([withSession])
  .validator(workspaceInput)
  .server(async ({ next, data, context }) => {
    const { db, user, session } = context
    const { site, cache, background } = getWebRuntime()
    // 刚登录时先等注册赠送到账，后面读到的余额才对，其余会话直接返回。放在这里而不是 withSession：
    // 旧页面换号要先由 withAccountUser 拒绝，不替新账号做任何事。
    // 没有 slug 的入口只解析默认空间再跳转、不读余额：不等，由跳转后的页面等，一次打开只等一份时间
    const signIn =
      data.slug === undefined
        ? NOT_RECENT
        : await settleRecentSignIn({ db, cache, background, fresh: { user, session } })
    const resolved =
      data.slug === undefined
        ? await resolveDefaultWorkspace(db, user, session.activeOrganizationId, site)
        : await resolveWorkspaceBySlug(db, user.id, data.slug, site)
    if (!resolved) throw notFound()
    return next({
      context: {
        ...resolved,
        /** 刚登录时积分到账的进度；读余额的入口据此告诉页面「还在到账」 */
        signIn,
        workspaceReadOnly: !templateConfig.tenancy.multiTenant && !resolved.workspace.isPersonal,
      },
    })
  })

/**
 * `.middleware([withEntitlement({ capability: 'ai.useModel', modelKey: 'pro-model' })])`.
 * Limits accept a requested total, or a callback using validated input and fresh context.
 * Mutations reject read-only team workspaces; read operations opt in with `access: 'read'`.
 */
export function withEntitlement<const Capability extends string = never>(
  requirement:
    | EntitlementRequirement<Capability>
    | ((ctx: {
        db: Database
        workspaceId: string
        userId: string
        data: { slug?: string | undefined }
      }) => EntitlementRequirement<Capability> | Promise<EntitlementRequirement<Capability>>),
  { access = 'write' }: { access?: 'read' | 'write' } = {},
) {
  return createMiddleware({ type: 'function' })
    .middleware([withWorkspace])
    .server(async ({ context, data, next }) => {
      if (access === 'write' && context.workspaceReadOnly)
        throw new AppError('WORKSPACE_READ_ONLY', 'Team account is read-only', {
          status: 403,
        })
      requireFeature('billing')
      const entitlements = await getEntitlements(context.db, context.workspace.id, {
        pastDueGraceDays: templateConfig.billing.pastDueGraceDays,
      })
      const required =
        typeof requirement === 'function'
          ? await requirement({
              db: context.db,
              workspaceId: context.workspace.id,
              userId: context.user.id,
              data,
            })
          : requirement
      requireEntitlement(entitlements, required)
      return next({ context: { entitlements } })
    })
}
