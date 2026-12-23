import {
  CHECKOUT_KEY,
  RETURN_TTL_MS,
  readStored,
  removeStored,
  writeStored,
} from '../tools/unlock-records.ts'

/**
 * 同一次停留里重选同一个积分包或套餐时沿用的结账标识（与账单页的 intent 相同的做法）：按返回键回来再点，
 * 打开的是同一个付款页，不会多开一单。回跳令牌是结账参数的一部分，同一标识的参数必须不变，所以一起沿用。
 * 换了选项、那一单已付完或已失效（服务端返回 BILLING_CHECKOUT_*）时换新的。
 * 页面没有重新加载时用内存里的，重新加载后用 sessionStorage 里的（与填写内容的记录同样 30 分钟）。
 */
interface CheckoutIntent {
  /** 账号、空间、付款方式、价格与发起页面 */
  readonly key: string
  readonly id: string
  readonly token: string
  readonly startedAt: number
}

/** 回跳令牌 6 小时有效（unlock.ts），留出付款的时间 */
const PAGE_LIMIT_MS = 5 * 60 * 60_000

let current: CheckoutIntent | null = null

export function reuseCheckout(key: string): CheckoutIntent | null {
  const stored = readStored(CHECKOUT_KEY) as CheckoutIntent | null
  const intent = current ?? stored
  const limit = current ? PAGE_LIMIT_MS : RETURN_TTL_MS
  return intent?.key === key && Date.now() - intent.startedAt < limit ? intent : null
}

export function startCheckout(key: string, token: string): CheckoutIntent {
  current = { key, id: crypto.randomUUID(), token, startedAt: Date.now() }
  writeStored(CHECKOUT_KEY, current)
  return current
}

export function endCheckout() {
  current = null
  removeStored(CHECKOUT_KEY)
}
