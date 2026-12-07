/**
 * 网站处理的 Stripe 通知事件（stripe/adapter.ts 的 switch，docs/05-billing.md §2）。
 * 正式端点核对（scripts/check-stripe-webhook.ts）与本地 `stripe listen` 转发（apps/web/e2e-live/stripe-listen.ts）共用这一份；
 * 端点少订一个，对应的入账、退款或争议就不会到达。核对脚本的用例保证它与适配器处理的事件一致。
 */
export const STRIPE_WEBHOOK_EVENTS = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  // 延迟付款失败：只把仍待付款的订单标为 failed（docs/runbooks/stripe-launch.md §2）
  'checkout.session.async_payment_failed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.paid',
  'invoice.payment_failed',
  'charge.refunded',
  'charge.dispute.created',
] as const
