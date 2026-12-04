import { m } from '../../paraglide/messages.js'

/**
 * 注册赠送够付时解锁卡上的文案（openspec unlock-login-funnel）。卡片在首页静态脚本里、预算很紧，
 * 这组六个语言的文案按需加载：只有未登录且报价 freeBonus > 0 时才取。
 */
export const freeCopy = {
  headline: (bonus: number) => m.readings_unlock_free_headline({ bonus: String(bonus) }),
  later: () => m.readings_unlock_free_later(),
  cta: () => m.readings_unlock_free_cta(),
  note: () => m.readings_unlock_free_note(),
}

export type FreeCopy = typeof freeCopy
