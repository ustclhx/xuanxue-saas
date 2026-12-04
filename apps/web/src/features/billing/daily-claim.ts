import type { DailyCreditsClaim } from '@xuanxue/credits'

/**
 * 领取事实独立于余额和 App 布局的 KV 检查结果；用完后仍显示原领取数量。
 * 今天的积分被同一邮箱的其他账户领走时（另一站或别名），本账户是 0，显示原因而不是「今日已领」。
 */
export function billingDailyClaimState(claim: DailyCreditsClaim | null | undefined) {
  if (!claim) return null
  if (!claim.own) return { status: 'elsewhere' as const }
  return { status: 'claimed' as const, credits: claim.credits }
}
