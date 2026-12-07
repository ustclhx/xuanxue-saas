import { enabledCurrency } from '@xuanxue/billing/currency'
import {
  getCreditBalance,
  getCreditBatches,
  getCreditLedger,
  getCreditSummary,
} from '@xuanxue/credits'
import {
  type Database,
  payment,
  plan,
  planPrice,
  purchase,
  refundRequest,
  scoped,
  subscription,
  webhookEvent,
} from '@xuanxue/db'
import { getEntitlements } from '@xuanxue/entitlements'
import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { batchStatus, creditSource, ledgerDetail, ledgerType } from './ledger-detail.ts'
import { billingSubscriptionSummary } from './summary.ts'

// 翻页只用「从第几条开始」：不把批次编号、流水编号等内部值交给浏览器（排序与 getCreditBatches / getCreditLedger 相同）
export const creditPageSchema = z.object({
  limit: z.number().int().min(1).max(100).default(25),
  offset: z.number().int().min(0).max(100_000).default(0),
})
export type UsagePageInput = { limit?: number; offset?: number }

export async function customerCatalog(
  db: Database,
  readiness: { id: string; available: boolean }[],
) {
  const plans = await db
    .select({
      id: plan.id,
      key: plan.key,
      name: plan.name,
      type: plan.type,
      credits: plan.credits,
      creditExpiryDays: plan.creditExpiryDays,
      features: plan.features,
    })
    .from(plan)
    .where(eq(plan.active, true))
    .orderBy(asc(plan.sort))
  const prices = await db
    .select({
      id: planPrice.id,
      planId: planPrice.planId,
      provider: planPrice.provider,
      amount: planPrice.amount,
      currency: planPrice.currency,
      interval: planPrice.interval,
      active: planPrice.active,
      synced: planPrice.providerPriceId,
    })
    .from(planPrice)
    .where(eq(planPrice.active, true))
  return {
    plans,
    // 未在 template.config 启用的付款方式（如关闭中的 PayPal）的价格不下发
    prices: prices
      .filter((price) => readiness.some((p) => p.id === price.provider))
      .map(({ synced, ...price }) => ({
        ...price,
        available:
          price.active &&
          Boolean(synced) &&
          !synced.startsWith('unsynced:') &&
          enabledCurrency(price.currency) !== null &&
          readiness.some((p) => p.id === price.provider && p.available),
      })),
    providers: readiness,
  }
}

export async function customerBilling(
  db: Database,
  workspaceId: string,
  role: string,
  pastDueGraceDays: number,
) {
  const entitlements = await getEntitlements(db, workspaceId, { pastDueGraceDays })
  const credits =
    role === 'owner' || role === 'admin' ? await getCreditBalance(db, workspaceId) : null
  const scope = scoped(db, workspaceId)
  const subscriptionFields = {
    id: subscription.id,
    provider: subscription.provider,
    planPriceId: subscription.planPriceId,
    name: plan.name,
    plan: { key: plan.key, sort: plan.sort, features: plan.features },
    pastDueSince: subscription.pastDueSince,
    status: subscription.status,
    currentPeriodEnd: subscription.currentPeriodEnd,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
  }
  // 订阅历史额外带出价格快照（账单页展示金额与周期）；当前订阅摘要只需套餐字段
  const history = await scope
    .select(subscription, {
      fields: {
        ...subscriptionFields,
        amount: planPrice.amount,
        currency: planPrice.currency,
        interval: planPrice.interval,
        priceActive: planPrice.active,
      },
    })
    .innerJoin(plan, eq(subscription.planId, plan.id))
    .innerJoin(planPrice, eq(subscription.planPriceId, planPrice.id))
    .orderBy(desc(subscription.createdAt))
    .limit(50)
  const currentSubscriptions =
    role === 'owner' || role === 'admin'
      ? await scope
          .select(subscription, {
            fields: subscriptionFields,
            where: sql`(${subscription.status} in ('active', 'trialing', 'past_due')
              or ${subscription.currentPeriodEnd} > now())`,
          })
          .innerJoin(plan, eq(subscription.planId, plan.id))
          .orderBy(desc(subscription.createdAt))
      : []
  const summary =
    role === 'owner' || role === 'admin'
      ? {
          ...billingSubscriptionSummary(currentSubscriptions, { pastDueGraceDays }),
          credits: await getCreditSummary(db, workspaceId),
        }
      : null
  // 套餐只带 key（页面按 key 显示本地化名称），权益字段不交给浏览器
  const subscriptions = history.map(({ plan, pastDueSince: _pastDueSince, ...sub }) => ({
    ...sub,
    planKey: plan.key,
  }))
  if (role !== 'owner')
    return {
      entitlements,
      summary,
      credits,
      subscriptions,
      payments: [],
      refunds: [],
    }
  const [payments, refunds] = await Promise.all([
    scope
      .select(payment, {
        fields: {
          id: payment.id,
          provider: payment.provider,
          amount: payment.amount,
          currency: payment.currency,
          status: payment.status,
          refundedAmount: payment.refundedAmount,
          paidAt: payment.paidAt,
        },
      })
      .orderBy(desc(payment.paidAt))
      .limit(50),
    scope
      .select(refundRequest, {
        fields: {
          id: refundRequest.id,
          paymentId: refundRequest.paymentId,
          status: refundRequest.status,
          createdAt: refundRequest.createdAt,
        },
      })
      .orderBy(desc(refundRequest.createdAt))
      .limit(50),
  ])
  return { entitlements, summary, credits, subscriptions, payments, refunds }
}

export async function customerUsage(
  db: Database,
  workspaceId: string,
  userId: string,
  role: string,
  input: UsagePageInput,
  kind: 'ledger' | 'batches',
) {
  const manager = role === 'owner' || role === 'admin'
  const limit = input.limit ?? 25
  const first: { limit: number; offset?: number } = { limit }
  const requested = { limit, offset: input.offset ?? 0 }
  const ledgerPage = kind === 'ledger' ? requested : first
  const ledger = await getCreditLedger(db, workspaceId, {
    ...ledgerPage,
    ...(manager ? {} : { userId }),
  })
  const batchPage = kind === 'batches' ? requested : first
  const [balance, batches] = manager
    ? await Promise.all([
        getCreditBalance(db, workspaceId),
        getCreditBatches(db, workspaceId, batchPage),
      ])
    : [null, null]
  // 只返回页面需要的已知值（ledger-detail.ts）：不返回流水与批次编号、内部引用、未登记的类型与状态
  return {
    ledger: {
      items: ledger.items.map(({ type, delta, refType, createdAt }) => ({
        type: ledgerType(type),
        delta,
        detail: ledgerDetail(refType),
        createdAt,
      })),
      next: ledger.nextCursor ? (ledgerPage.offset ?? 0) + ledger.items.length : null,
    },
    balance,
    batches: batches
      ? {
          items: batches.items.map(({ source, amount, remaining, status, expiresAt }) => ({
            source: creditSource(source),
            amount,
            remaining,
            status: batchStatus(status),
            expiresAt,
          })),
          next: batches.nextCursor ? (batchPage.offset ?? 0) + batches.items.length : null,
        }
      : null,
  }
}

/**
 * 按 Stripe 结账编号找一天内已处理的结账完成通知里的订阅编号。
 * 条件与部分索引 webhook_event_stripe_checkout_session_idx 一致（平台与类型写成字面量，规划器才能用上索引）；
 * 单独导出是为了让集成测试对生产实际生成的查询核对执行计划。
 */
export function stripeCheckoutSubscription(db: Database, checkoutSessionId: string) {
  return db
    .select({
      subscription: sql<string | null>`${webhookEvent.payload}->'data'->'object'->>'subscription'`,
    })
    .from(webhookEvent)
    .where(
      sql`${webhookEvent.provider} = 'stripe' and ${webhookEvent.type} = 'checkout.session.completed'
        and (${webhookEvent.payload}->'data'->'object'->>'id') = ${checkoutSessionId}
        and ${webhookEvent.receivedAt} > now() - interval '1 day'
        and ${webhookEvent.status} = 'processed'`,
    )
    .limit(1)
}

/**
 * 付款回跳页查「这一笔」是否已入账（退款后仍算到过账），只看本空间：
 * - 一次性付款：按平台订单或结账编号（Stripe 结账编号、PayPal 订单）查本空间的购买记录；
 * - Stripe 订阅：只认结账编号，订阅从一天内已处理的 checkout.session.completed 通知取得（不接受页面传来的订阅编号，
 *   否则未匹配的结账编号配上本空间另一条已付款订阅会被当成这一笔）；
 * - PayPal 订阅：回跳带订阅编号，按它查。
 * 订阅在本空间名下且本空间有它的付款记录才算到账（建关联不发积分，首笔付款入账才发）。
 */
export async function checkoutReceived(
  db: Database,
  workspaceId: string,
  input:
    | { provider: 'stripe'; providerRef: string }
    | { provider: 'paypal'; providerRef?: string; subscriptionId?: string },
) {
  const scope = scoped(db, workspaceId)
  if (input.providerRef) {
    const [order] = await scope.select(purchase, {
      fields: { status: purchase.status },
      where: sql`${purchase.provider} = ${input.provider} and ${purchase.providerOrderId} = ${input.providerRef}`,
    })
    if (order) return order.status === 'paid' || order.status === 'refunded'
  }
  let providerSubscriptionId: string | undefined
  if (input.provider === 'stripe') {
    const [completed] = await stripeCheckoutSubscription(db, input.providerRef)
    providerSubscriptionId = completed?.subscription ?? undefined
  } else providerSubscriptionId = input.subscriptionId
  if (!providerSubscriptionId) return false
  // 条件放进 scoped 的 where：再链 .where() 会覆盖空间过滤；付款也限定本空间
  const [paid] = await scope
    .select(subscription, {
      fields: { id: payment.id },
      where: sql`${subscription.provider} = ${input.provider} and ${subscription.providerSubscriptionId} = ${providerSubscriptionId}`,
    })
    .innerJoin(
      payment,
      and(eq(payment.subscriptionId, subscription.id), eq(payment.workspaceId, workspaceId)),
    )
    .limit(1)
  return Boolean(paid)
}
