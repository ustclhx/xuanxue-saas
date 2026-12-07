import type { createPaymentRuntime } from '@xuanxue/billing'
import { AppError } from '@xuanxue/shared'
import { templateConfig } from '../../server/template-config.ts'

type PaymentRuntime = ReturnType<typeof createPaymentRuntime>
type Readiness = PaymentRuntime['readiness']

/**
 * 只读页面用的支付运行时：支付未配置（生产收款关闭时不设 PAYMENT_MODE）或配置无效时返回 null，
 * 页面照常显示并关闭购买、退款执行与回调重放入口；结账、回调、退款提交与执行仍按 503 拒绝。
 */
export function paymentRuntimeOrNull(create: () => PaymentRuntime): PaymentRuntime | null {
  try {
    return create()
  } catch (error) {
    if (!(error instanceof AppError) || error.status !== 503) throw error
    return null
  }
}

/** 读页面用的支付渠道状态：未配置或配置无效时，所有渠道按不可用返回 */
export function readinessOrClosed(create: () => PaymentRuntime): Readiness {
  return (
    paymentRuntimeOrNull(create)?.readiness ??
    templateConfig.billing.providers.map((id) => ({ id, available: false }))
  )
}

/** 至少有一个启用的渠道可用（凭据齐全）：账单页退款区与退款提交共用这一个判断 */
export function hasUsableProvider(runtime: Pick<PaymentRuntime, 'readiness'> | null): boolean {
  return Boolean(runtime?.readiness.some((provider) => provider.available))
}

/** 没有任何可用渠道时按收款关闭处理：抛 503，与支付未配置同一个分支 */
export function requireUsableProvider<T extends Pick<PaymentRuntime, 'readiness'>>(runtime: T): T {
  if (!hasUsableProvider(runtime))
    throw new AppError('BILLING_UNAVAILABLE', 'No payment provider is available', { status: 503 })
  return runtime
}
