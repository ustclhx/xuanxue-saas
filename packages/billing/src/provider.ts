import type {
  JsonValue,
  PaymentKind,
  PaymentProviderId,
  Plan,
  PlanPrice,
  SubscriptionStatus,
} from '@xuanxue/db/schema'

/** Invalid delivery authentication; transport/enrichment failures remain retryable errors. */
export class WebhookVerificationError extends Error {
  /**
   * 请求根本没带签名头时为 true：真实的平台回调一定带签名头，这类请求来自扫描器等，
   * 只记日志、不发运营告警；带了签名头却验不过才说明回调配置出了问题。
   */
  readonly missingSignature: boolean

  constructor(message: string, options: { missingSignature?: boolean } = {}) {
    super(message)
    this.missingSignature = options.missingSignature ?? false
  }
}

/**
 * 付款方式被平台拒绝（PayPal INSTRUMENT_DECLINED）：买家可在同一订单的付款页重新选择方式。
 * `retryUrl` 由订单 ID 与环境拼出，不含平台响应正文。
 */
export class PaymentDeclinedError extends Error {
  readonly retryUrl: string

  constructor(retryUrl: string) {
    super('Payment instrument declined')
    this.retryUrl = retryUrl
    this.name = 'PaymentDeclinedError'
  }
}

export type { PaymentProviderId } from '@xuanxue/db/schema'

export interface ProviderCapabilities {
  portal: boolean
  changePlan: boolean
  refundsViaApi: boolean
  merchantOfRecord: boolean
}

/** Metadata is trusted only when establishing the initial local association. */
export interface CheckoutMetadata {
  workspaceId: string
  planPriceId: string
  userId: string
}

/**
 * 支付页上的站点展示，由服务端按请求站点与语言生成，不接受客户端文本（避免写入出生信息等输入）。
 * `locale` 为应用语言 id（如 `zh-Hant`），由各适配器映射为平台格式；不支持的适配器忽略。
 */
export interface CheckoutPresentation {
  brandName: string
  locale: string
  description: string
  /** 购买所在站点 id，写入平台元数据便于后台按站对账；不参与本地归属判断 */
  site?: string
  /** 卡账单描述后缀（拉丁字母），拼在账户级前缀之后区分站点；不支持的适配器忽略 */
  statementDescriptorSuffix?: string
}

export interface CheckoutInput {
  workspaceId: string
  userId: string
  price: PlanPrice
  mode: 'subscription' | 'one_time'
  successUrl: string
  cancelUrl: string
  customerEmail: string
  providerCustomerId?: string
  idempotencyKey: string
  presentation?: CheckoutPresentation
}

export interface SubscriptionSnapshot {
  providerSubscriptionId: string
  providerCustomerId: string | null
  providerPriceId: string
  status: SubscriptionStatus
  /** Preserve the actual remote status for reconciliation (e.g. PayPal SUSPENDED). */
  remoteStatus: string
  /** Unpaid remote subscriptions may have no service period. */
  currentPeriodStart: Date | null
  currentPeriodEnd: Date | null
  cancelAtPeriodEnd: boolean
  canceledAt: Date | null
  trialEnd: Date | null
  pastDueSince: Date | null
  metadata: CheckoutMetadata | null
  raw: JsonValue
}

export interface OrderSnapshot {
  providerOrderId: string
  providerCustomerId: string | null
  providerPriceId: string | null
  status: 'pending' | 'paid' | 'refunded' | 'failed'
  /** 平台原始订单状态（如 PayPal APPROVED），供补 capture 区分已批准与未批准；status 映射不变 */
  remoteStatus?: string
  /**
   * 订单上已有的扣款（PayPal capture）：编号、平台原始状态与扣款时间。没有扣款或平台不提供时为 null / 缺省。
   * 补扣款任务按这里的原始状态分流，不依赖上面的 status 映射。
   */
  capture?: { id: string; status: string; createdAt: Date } | null
  amount: number
  currency: string
  metadata: CheckoutMetadata | null
  raw: JsonValue
}

/** Stripe PaymentIntent, PayPal Capture (one_time) or Sale (subscription). */
export interface PaymentReference {
  providerPaymentId: string
  kind: PaymentKind
}

export type PaymentAssociation =
  | { kind: 'one_time'; providerOrderId: string; providerSubscriptionId?: never }
  | {
      kind: 'initial' | 'renewal' | 'adjustment'
      providerSubscriptionId: string
      providerOrderId?: never
    }

export type PaymentSnapshot = (
  | (Extract<PaymentAssociation, { kind: 'one_time' }> & { period: null })
  | (Extract<PaymentAssociation, { kind: 'initial' | 'renewal' | 'adjustment' }> & {
      period: { start: Date; end: Date }
    })
) & {
  providerPaymentId: string
  /** Actual historical price, independent of the current mutable subscription. */
  providerPriceId?: string | null
  providerCustomerId: string | null
  amount: number
  currency: string
  paidAt: Date
  /** null means the provider does not expose a cumulative total; preserve local refunds. */
  refundedAmount: number | null
  status: 'succeeded' | 'refunded' | 'partially_refunded' | 'disputed'
  metadata: CheckoutMetadata | null
  raw: JsonValue
}

interface EventBase {
  provider: PaymentProviderId
  occurredAt: Date
  raw: JsonValue
}

/** Every delivery is deduplicated as a unit; its typed events are processed in one transaction. */
export type NormalizedEvent = EventBase &
  (
    | ({
        type: 'checkout.completed'
        providerCheckoutId: string
        providerCustomerId: string | null
        metadata: CheckoutMetadata
      } & (
        | { mode: 'subscription'; providerSubscriptionId: string; providerOrderId?: never }
        | { mode: 'one_time'; providerOrderId: string; providerSubscriptionId?: never }
      ))
    | {
        type: 'subscription.activated'
        subscription: SubscriptionSnapshot
      }
    | {
        type: 'subscription.updated'
        subscription: SubscriptionSnapshot
      }
    | {
        type: 'subscription.renewed'
        providerSubscriptionId: string
        providerPaymentId: string
        periodStart: Date
        periodEnd: Date
      }
    | {
        type: 'subscription.past_due'
        providerSubscriptionId: string
        pastDueSince: Date
        status: 'past_due' | 'paused'
      }
    | {
        type: 'subscription.canceled'
        providerSubscriptionId: string
        status: 'canceled' | 'expired'
        canceledAt: Date
        currentPeriodEnd: Date | null
      }
    | {
        type: 'payment.succeeded'
        payment: PaymentSnapshot
      }
    | {
        type: 'payment.refunded'
        providerPaymentId: string
        providerRefundId: string
        amount: number
        currency: string
        /** Cumulative refunded amount, not this refund's delta. */
        refundedAmount: number | null
      }
    | {
        /** 一次性订单付款失败（如延迟到账的付款方式最终失败）；只把未入账的订单标记 failed */
        type: 'order.failed'
        providerOrderId: string
      }
    | {
        type: 'payment.disputed'
        providerPaymentId: string
        providerDisputeId: string
        amount: number
        currency: string
      }
  )

export interface VerifiedWebhook {
  providerEventId: string
  /** Original remote event name, including deliveries with zero supported internal events. */
  type: string
  events: NormalizedEvent[]
}

export interface RefundInput extends PaymentReference {
  /** Stable request ID reused on retries and concurrent review attempts. */
  idempotencyKey: string
  /** Smallest currency unit; omitted means refund the remaining full amount. */
  amount?: number
  currency: string
}

export interface PlanSyncInput {
  /** credits 可选：Stripe 用于本地化积分包商品说明，缺省时不写说明 */
  plan: Pick<Plan, 'id' | 'key' | 'name' | 'type' | 'active'> & { credits?: number }
  price: Pick<PlanPrice, 'id' | 'interval' | 'amount' | 'currency' | 'active'>
  /** Existing mapping allows adapters to reuse immutable remote prices/plans. */
  providerPriceId?: string
  idempotencyKey: string
}

/** All platform access, including missing-association repair and reconciliation, stays here. */
export interface PaymentProvider {
  readonly id: PaymentProviderId
  readonly capabilities: ProviderCapabilities
  createCheckout(input: CheckoutInput): Promise<{ url: string; providerRef: string }>
  /** PayPal capture advances remote state; only verified payment events grant credits. */
  confirmCheckout?(providerRef: string, options: { idempotencyKey: string }): Promise<void>
  verifyWebhook(req: Request, rawBody: string): Promise<VerifiedWebhook>
  cancelSubscription(subId: string, opts: { atPeriodEnd: boolean }): Promise<void>
  resumeSubscription?(subId: string): Promise<void>
  changePlan?(subId: string, newPrice: PlanPrice, opts: { atPeriodEnd: boolean }): Promise<void>
  getPortalUrl?(customerId: string, returnUrl: string): Promise<string>
  refund?(input: RefundInput): Promise<{ providerRefundId: string }>
  getSubscription(subId: string): Promise<SubscriptionSnapshot>
  getOrder(orderId: string): Promise<OrderSnapshot>
  /** options.timeoutMs：只读查询的截止时间，适配器支持时生效（PayPal），取令牌不受影响 */
  getPayment(payment: PaymentReference, options?: { timeoutMs?: number }): Promise<PaymentSnapshot>
  syncPlan(input: PlanSyncInput): Promise<{ providerPriceId: string }>
}
