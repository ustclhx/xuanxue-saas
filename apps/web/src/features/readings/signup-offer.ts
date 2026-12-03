import { templateConfig } from '../../server/template-config.ts'

/**
 * 「新注册这一份免费」的唯一判定（openspec unlock-login-funnel 决策 1）：解锁卡、从解锁进入的登录页与注册页提示
 * 都只经这里决定写不写「免费」。价格是运行时设置（后台可改），所以在用到时按当前价格判断，不写死在文案里。
 */
export function coversWithSignupBonus(credits: number, bonus: number): boolean {
  return bonus > 0 && credits > 0 && bonus >= credits
}

/**
 * 新注册账号可得的注册赠送积分（只承诺注册赠送，不含每日领取：后者后台可改、会过期）。
 * 2026-11-18 之后注册的账号才发（billing/signup-eligibility.ts），新注册一定满足，所以直接取配置值。
 */
export function newAccountSignupBonus(): number {
  return templateConfig.credits.enabled ? templateConfig.billing.signupBonusCredits : 0
}
