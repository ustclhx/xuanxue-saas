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

/**
 * 解锁卡报价里的 `freeBonus`：注册赠送够付这一份时为赠送额，否则为 0。在服务端算好随报价返回，
 * 卡片只看它是否大于 0（卡片在首页脚本里，少带一个判定函数）。
 */
export function freeSignupBonus(credits: number): number {
  const bonus = newAccountSignupBonus()
  return coversWithSignupBonus(credits, bonus) ? bonus : 0
}
