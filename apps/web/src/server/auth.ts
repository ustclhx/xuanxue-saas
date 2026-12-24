import { type AuthEnv, type CreateAuthDeps, createAuth } from '@xuanxue/auth'
import type { Database } from '@xuanxue/db'
import { signupBonusCreditsFor } from '../features/billing/signup-eligibility.ts'
import {
  settleNewAccountCredits,
  settleSignupBonus,
} from '../features/billing/signup-settle.server.ts'
import type { AfterResponse } from './after-response.ts'
import { templateConfig } from './template-config.ts'
import { resolveWorkspaceMaxSeats } from './workspace-data.ts'

/**
 * 中立认证工厂；发信、注册准入与删除外部能力由 composition root 注入。
 * 积分在登录响应之后发（openspec move-sign-in-near-database）：注册赠送与首日每日积分（「版本 B」首次登录即到账 20）
 * 在注册或验证邮箱后发；符合资格但还没领到的新用户，每次登录补发一次注册赠送。没有 `afterResponse` 的场合
 * （后台事务里的认证写入、预渲染）不建立登录状态，也不发放。
 */
export function createWebAuth(
  config: AuthEnv,
  db: Database,
  deps: Omit<CreateAuthDeps, 'config' | 'onEmailVerified' | 'onSignedIn'> & {
    readonly afterResponse?: AfterResponse
  },
) {
  const { afterResponse, ...rest } = deps
  return createAuth(config, db, {
    ...rest,
    config: templateConfig,
    resolveMaxSeats: deps.resolveMaxSeats ?? resolveWorkspaceMaxSeats,
    ...(afterResponse && {
      onEmailVerified: ({ id }) =>
        afterResponse.add(`credits:${id}`, () => settleNewAccountCredits(db, id)),
      // 注册与登录在同一请求里完成时上面已经登记，不重复；老账户没有注册赠送，不多查库
      onSignedIn: ({ id, createdAt }) => {
        if (signupBonusCreditsFor(createdAt) > 0)
          afterResponse.add(`credits:${id}`, () => settleSignupBonus(db, id))
      },
    }),
  })
}
