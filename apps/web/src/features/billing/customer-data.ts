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
  refundRequest,
  scoped,
  subscription,
} from '@xuanxue/db'
import { getEntitlements } from '@xuanxue/entitlements'
import { asc, desc, eq, sql } from 'drizzle-orm'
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
