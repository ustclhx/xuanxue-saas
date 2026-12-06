import { m } from '../../paraglide/messages.js'

// 积分有效期的说法只在这里按有效期取文案（credit-expiry-copy.test.ts 守护）：积分包有效期由套餐
// creditExpiryDays 决定，衍生项目可以改，「不过期」只能在有效期为空时出现。页面不直接调用这些「不过期」文案。
// 项目改动：本项目的定价页是自有实现（pricing_pack_expiry 只说有期限），没有模板定价页的积分包有效期函数。

/** 账单页积分包有效期（余额卡片、购买选项） */
export function billingPackExpiry(days: number | null): string {
  return days === null
    ? m.billing_page_pack_permanent()
    : m.billing_page_pack_expiry({ count: days })
}

/** 用量页积分批次的到期列 */
export function batchExpiry<T>(
  expiresAt: T | null | undefined,
  format: (value: T) => string,
): string {
  return expiresAt ? format(expiresAt) : m.usage_page_no_expiry()
}
