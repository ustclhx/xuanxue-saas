import { m } from '../../paraglide/messages.js'
import type { SignupBonusReason } from '../billing/signup-eligibility.ts'

/**
 * 解锁登录回跳后没拿到注册赠送的原因（只有少数新账户会看到）。解锁卡在首页静态脚本里、预算很紧，
 * 与 free-copy.ts 一样按需加载这组六个语言的文案。
 */
export function bonusReasonText(reason: SignupBonusReason): string {
  return reason === 'blacklisted'
    ? m.readings_unlock_bonus_excluded()
    : m.readings_unlock_bonus_used()
}
