import { type AuthEnv, type CreateAuthDeps, checkAuthEntry, createAuth } from '@xuanxue/auth'
import type { Database } from '@xuanxue/db'
import type { BackgroundTasks } from '@xuanxue/platform'
import { log } from '@xuanxue/shared/log'
import {
  backfillSignupBonus,
  type CreditsAccount,
  grantNewAccountCredits,
} from '../features/billing/signup-grant.server.ts'
import { templateConfig } from './template-config.ts'
import { resolveWorkspaceMaxSeats } from './workspace-data.ts'

/** 响应前发积分的总时限（多笔合计）：账户锁被占住或数据库慢时，不拖住已经完成的登录 */
const GRANT_WAIT_MS = 3000

type WebAuthDeps = Omit<CreateAuthDeps, 'config' | 'onEmailVerified' | 'onSignedIn'> & {
  /** 必填：发放本身要登记到请求的后台任务，返回响应后平台才会让它做完 */
  readonly background: BackgroundTasks
}

/** 转给登录 Worker 之前的入口检查，与 createWebAuth 用同一份依赖；通过返回 null */
export function checkWebAuthEntry(
  config: AuthEnv,
  db: Database,
  { background: _, ...deps }: Omit<WebAuthDeps, 'entryChecks'>,
  request: Request,
): Promise<Response | null> {
  return checkAuthEntry(config, db, { ...deps, config: templateConfig }, request)
}

/**
 * 中立认证工厂；发信、注册准入与删除外部能力由 composition root 注入。
 * 积分在账号和会话都写好之后、响应返回之前发（openspec move-sign-in-near-database）：注册或验证邮箱后发注册赠送与
 * 首日每日积分（「版本 B」首次登录即到账 20）；其他登录补发漏掉的注册赠送。回调只记下账户，由 handler 统一发。
 * 到 GRANT_WAIT_MS 还没发完就先返回登录结果，发放由 background 登记着继续；没办成的注册赠送由下次登录补。
 */
export function createWebAuth(config: AuthEnv, db: Database, { background, ...deps }: WebAuthDeps) {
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
    if (tasks.length === 0) return response
    const granting = (async () => {
      for (const grant of tasks) await grant()
    })().catch((error) => log.error('credits.sign_in.grant_failed', { error }))
    background.waitUntil(granting)
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        log.warn('credits.sign_in.deferred', { waitedMs: GRANT_WAIT_MS })
        resolve()
      }, GRANT_WAIT_MS)
    })
    await Promise.race([granting, deadline])
    clearTimeout(timer)
    return response
  }
  return { ...auth, handler, fetch: handler }
}
