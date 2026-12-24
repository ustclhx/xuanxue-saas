import { type AuthEnv, type CreateAuthDeps, createAuth } from '@xuanxue/auth'
import type { Database } from '@xuanxue/db'
import {
  backfillSignupBonus,
  type CreditsAccount,
  grantNewAccountCredits,
} from '../features/billing/signup-grant.server.ts'
import { templateConfig } from './template-config.ts'
import { resolveWorkspaceMaxSeats } from './workspace-data.ts'

/**
 * 中立认证工厂；发信、注册准入与删除外部能力由 composition root 注入。
 * 积分在账号和会话都写好之后、响应返回之前发（openspec move-sign-in-near-database）：注册或验证邮箱后发注册赠送与
 * 首日每日积分（「版本 B」首次登录即到账 20）；其他登录补发漏掉的注册赠送。回调只记下账户，由 handler 统一发。
 */
export function createWebAuth(
  config: AuthEnv,
  db: Database,
  deps: Omit<CreateAuthDeps, 'config' | 'onEmailVerified' | 'onSignedIn'>,
) {
  const due = new Map<string, () => Promise<void>>()
  const auth = createAuth(config, db, {
    ...deps,
    config: templateConfig,
    resolveMaxSeats: deps.resolveMaxSeats ?? resolveWorkspaceMaxSeats,
    onEmailVerified: ({ id, createdAt }) => {
      due.set(id, () => grantNewAccountCredits(db, { id, createdAt }))
    },
    // 注册、验证与登录在同一请求里完成时上面已经记下，不重复
    onSignedIn: (user: CreditsAccount) => {
      if (!due.has(user.id)) due.set(user.id, () => backfillSignupBonus(db, user))
    },
  })
  const handler = async (request: Request) => {
    const response = await auth.handler(request)
    const tasks = [...due.values()]
    due.clear()
    for (const grant of tasks) await grant()
    return response
  }
  return { ...auth, handler, fetch: handler }
}
