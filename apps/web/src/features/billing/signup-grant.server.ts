import { grantSignupBonus, hasSignupBonus } from '@xuanxue/billing'
import { grantDailyCredits } from '@xuanxue/credits'
import type { Database } from '@xuanxue/db'
import { log } from '@xuanxue/shared/log'
import { templateConfig } from '../../server/template-config.ts'
import { signupBonusCreditsFor } from './signup-eligibility.ts'

// 登录、注册、验证邮箱时发积分（openspec move-sign-in-near-database）：账号和会话写好之后、响应返回之前执行（server/auth.ts）。
// 资格与「每个规范化邮箱只发一次」都由 grantSignupBonus / grantDailyCredits 的事务决定。
// 发放失败只记日志，不影响登录；注册赠送由下次登录补，每日积分由应用区与解锁卡的每日检查补。

/** `createdAt` 取自认证库刚写入或读出的用户行，不是客户端给的 */
export interface CreditsAccount {
  readonly id: string
  readonly createdAt: Date
}

/** 新注册或刚验证邮箱：首日每日积分与注册赠送。先发每日，中途断掉时注册赠送一定还没发，下次登录会补 */
export async function grantNewAccountCredits(db: Database, user: CreditsAccount): Promise<void> {
  if (!templateConfig.credits.enabled) return
  if (templateConfig.credits.dailyEnabled) {
    try {
      await grantDailyCredits({ db, userId: user.id, enabled: true })
    } catch (error) {
      log.warn('credits.daily.verify_claim_failed', { userId: user.id, error })
    }
  }
  await grantMissing(db, user, false)
}

/** 登录时补发漏掉的注册赠送；11-18 前注册的账户不查库，已领到的只查一次 */
export async function backfillSignupBonus(db: Database, user: CreditsAccount): Promise<void> {
  if (signupBonusCreditsFor(user.createdAt) > 0) await grantMissing(db, user, true)
}

async function grantMissing(db: Database, { id, createdAt }: CreditsAccount, checkFirst: boolean) {
  try {
    if (checkFirst && (await hasSignupBonus(db, id))) return
    const signupBonusCredits = signupBonusCreditsFor(createdAt)
    await grantSignupBonus({ db, userId: id, config: { signupBonusCredits } })
  } catch (error) {
    log.error('credits.signup.grant_failed', { userId: id, error })
  }
}
