import {
  billingCustomer,
  type Database,
  member,
  organization,
  type PaymentProviderId,
  type Purchase,
  plan,
  planPrice,
  purchase,
  type Subscription,
  subscription,
  user,
} from '@xuanxue/db'
import { AppError } from '@xuanxue/shared'
import { and, desc, eq, inArray, isNull, ne, or } from 'drizzle-orm'
import {
  currencyFor,
  type EnabledCurrency,
  enabledCurrency,
  selectCurrencyPrice,
} from './currency.ts'
import { type BillingProviders, lockWorkspaceBilling } from './events.ts'
import { nextPastDueSince } from './past-due.ts'
import type { WebhookTransaction } from './pipeline.ts'
import {
  type CheckoutPresentation,
  PaymentDeclinedError,
  type SubscriptionSnapshot,
} from './provider.ts'
import { auditSubscriptionChange } from './subscription-audit.ts'

export interface BillingServiceContext {
  db: Database
  providers: BillingProviders
  enabledProviders: readonly PaymentProviderId[]
}
export interface BillingActor {
  workspaceId: string
  userId: string
  ip?: string | null
}
export interface SubscriptionInput extends BillingActor {
  subscriptionId: string
}
export interface CreateCheckoutInput extends BillingActor {
  provider: PaymentProviderId
  planPriceId: string
  /** UUID generated once per checkout intent; reuse on retries. */
  idempotencyKey: string
  /** Trusted route-generated URLs, never forwarded from request bodies. */
  successUrl: string
  cancelUrl: string
  confirmSwitch?: boolean
  expectedOldSubscriptionId?: string
  /**
   * 一次性订单在支付页上的站点展示：路由按请求站点与语言生成品牌和语言，
   * 商品说明由这里按所选积分包的积分数生成，不接受客户端文本。
   */
  presentation?: Omit<CheckoutPresentation, 'description'> & {
    describe(plan: { credits: number }): string
  }
}
function fail(code: string, message: string, status = 409): never {
  throw new AppError(code, message, { status })
}
function providerFor(ctx: BillingServiceContext, id: PaymentProviderId) {
  const provider = ctx.providers[id]
  if (!ctx.enabledProviders.includes(id) || !provider || provider.id !== id)
    fail('BILLING_PROVIDER_DISABLED', 'Payment provider unavailable', 400)
  return provider
}
async function owner(db: Database | WebhookTransaction, actor: BillingActor) {
  const [account] = await db
    .select({ email: user.email })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .innerJoin(organization, eq(member.organizationId, organization.id))
    .where(
      and(
        eq(member.organizationId, actor.workspaceId),
        eq(member.userId, actor.userId),
        eq(member.role, 'owner'),
        isNull(organization.deletedAt),
        or(eq(user.banned, false), isNull(user.banned)),
      ),
    )
  if (!account) fail('BILLING_OWNER_REQUIRED', 'An active account owner is required', 403)
  return account
}
/**
 * 服务端选价（localize-checkout-currency D4/D7）：客户端提交的价格 ID 只用来确定 (套餐, 周期)，
 * 实际扣款的价格行在同一 (套餐, 平台, 周期) 的可售行中按目标币种选出；`fallbackUsd` 时目标币种缺失回退 USD。
 * 可售 = 价格与套餐都启用、已同步到平台、币种属于启用集合、周期与套餐类型一致。
 */
async function selectPrice(
  ctx: BillingServiceContext,
  id: string,
  provider: PaymentProviderId,
  currency: EnabledCurrency,
  fallbackUsd: boolean,
  checkoutWorkspaceId?: string,
) {
  providerFor(ctx, provider)
  const [requested] = await ctx.db
    .select()
    .from(planPrice)
    .where(and(eq(planPrice.id, id), eq(planPrice.provider, provider)))
  if (!requested) fail('BILLING_PRICE_UNAVAILABLE', 'Unknown price for this provider', 400)
  if (requested.interval !== null && checkoutWorkspaceId) {
    // 周期末取消仍是平台上的有效订阅，重订必须沿用币种；不能用只查续费订阅的 current()。
    const [existing] = await ctx.db
      .select({ currency: planPrice.currency })
      .from(subscription)
      .innerJoin(planPrice, eq(subscription.planPriceId, planPrice.id))
      .where(
        and(
          eq(subscription.workspaceId, checkoutWorkspaceId),
          eq(subscription.provider, provider),
          inArray(subscription.status, ['trialing', 'active', 'past_due']),
        ),
      )
      .orderBy(desc(subscription.createdAt), desc(subscription.id))
      .limit(1)
    if (existing) {
      const existingCurrency = enabledCurrency(existing.currency)
      if (!existingCurrency)
        fail('BILLING_PRICE_UNAVAILABLE', 'Current subscription currency unavailable')
      currency = existingCurrency
      fallbackUsd = false
    }
  }
  const rows = await ctx.db
    .select({ price: planPrice, plan })
    .from(planPrice)
    .innerJoin(plan, eq(planPrice.planId, plan.id))
    .where(
      and(
        eq(planPrice.planId, requested.planId),
        eq(planPrice.provider, provider),
        requested.interval === null
          ? isNull(planPrice.interval)
          : eq(planPrice.interval, requested.interval),
        eq(planPrice.active, true),
        eq(plan.active, true),
      ),
    )
    .orderBy(desc(planPrice.createdAt), desc(planPrice.id))
  const usable = rows
    .filter(
      (row) =>
        enabledCurrency(row.price.currency) &&
        row.price.providerPriceId &&
        !row.price.providerPriceId.startsWith('unsynced:') &&
        (row.plan.type === 'subscription') === (row.price.interval !== null),
    )
    .map((row) => ({ ...row, currency: row.price.currency }))
  const found = fallbackUsd
    ? selectCurrencyPrice(usable, currency)
    : usable.find((row) => row.currency.toUpperCase() === currency)
  if (!found)
    fail(
      'BILLING_PRICE_UNAVAILABLE',
      fallbackUsd
        ? 'An active synced price in an enabled currency is required'
        : `No active synced ${currency} price for this plan`,
      400,
    )
  return { price: found.price, plan: found.plan }
}
async function current(db: Database | WebhookTransaction, workspaceId: string) {
  const [winner] = await db
    .select()
    .from(subscription)
    .where(
      and(
        eq(subscription.workspaceId, workspaceId),
        inArray(subscription.status, ['trialing', 'active', 'past_due', 'paused']),
        eq(subscription.cancelAtPeriodEnd, false),
      ),
    )
  return winner
}
async function ownedSubscription(ctx: BillingServiceContext, input: SubscriptionInput) {
  await owner(ctx.db, input)
  const [sub] = await ctx.db
    .select()
    .from(subscription)
    .where(
      and(
        eq(subscription.id, input.subscriptionId),
        eq(subscription.workspaceId, input.workspaceId),
      ),
    )
  if (!sub) fail('BILLING_SUBSCRIPTION_NOT_FOUND', 'Subscription unavailable', 404)
  providerFor(ctx, sub.provider)
  return sub
}
async function locked<T>(
  ctx: BillingServiceContext,
  actor: BillingActor,
  action: (tx: WebhookTransaction) => Promise<T>,
) {
  return ctx.db.transaction(async (tx) => {
    await lockWorkspaceBilling(tx, actor.workspaceId)
    await owner(tx, actor)
    return action(tx)
  })
}
function unchanged(before: Subscription, after: Subscription | undefined) {
  if (!after || before.updatedAt.getTime() !== after.updatedAt.getTime())
    fail('BILLING_SUBSCRIPTION_CHANGED', 'Subscription changed; reload before retrying')
}
async function reload(tx: WebhookTransaction, sub: Subscription) {
  const [row] = await tx
    .select()
    .from(subscription)
    .where(and(eq(subscription.id, sub.id), eq(subscription.workspaceId, sub.workspaceId)))
  return row
}
async function persistSnapshot(
  ctx: BillingServiceContext,
  actor: BillingActor,
  sub: Subscription,
  snapshot: SubscriptionSnapshot,
  operation: 'cancel' | 'resume' | 'change',
) {
  if (snapshot.providerSubscriptionId !== sub.providerSubscriptionId)
    fail('BILLING_SNAPSHOT_MISMATCH', 'Provider returned a different subscription')
  await locked(ctx, actor, async (tx) => {
    unchanged(sub, await reload(tx, sub))
    if (operation === 'resume') {
      const winner = await current(tx, sub.workspaceId)
      if (winner && winner.id !== sub.id)
        fail('BILLING_RENEWING_SUBSCRIPTION_EXISTS', 'Another subscription is renewing')
    }
    const [mapping] = await tx
      .select()
      .from(planPrice)
      .where(
        and(
          eq(planPrice.provider, sub.provider),
          eq(planPrice.providerPriceId, snapshot.providerPriceId),
        ),
      )
    if (!mapping) fail('BILLING_SNAPSHOT_MISMATCH', 'Provider returned an unknown price')
    const now = new Date()
    await tx
      .update(subscription)
      .set({
        planId: mapping.planId,
        planPriceId: mapping.id,
        status: snapshot.status,
        cancelAtPeriodEnd: snapshot.cancelAtPeriodEnd,
        canceledAt: snapshot.canceledAt,
        trialEnd: snapshot.trialEnd,
        pastDueSince: nextPastDueSince(
          sub.pastDueSince,
          snapshot.status,
          snapshot.pastDueSince ?? now,
        ),
        raw: snapshot.raw,
        lastEventAt: now,
        ...(snapshot.currentPeriodEnd &&
        (!sub.currentPeriodEnd || snapshot.currentPeriodEnd >= sub.currentPeriodEnd)
          ? {
              currentPeriodStart: snapshot.currentPeriodStart,
              currentPeriodEnd: snapshot.currentPeriodEnd,
            }
          : {}),
      })
      .where(and(eq(subscription.id, sub.id), eq(subscription.workspaceId, actor.workspaceId)))
    const after = await reload(tx, sub)
    if (after)
      await auditSubscriptionChange(tx, sub, after, operation, actor.userId, actor.ip ?? null)
  })
}

export async function createCheckout(ctx: BillingServiceContext, input: CreateCheckoutInput) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.idempotencyKey))
    fail('BILLING_INVALID_IDEMPOTENCY_KEY', 'Checkout requires an idempotency UUID', 400)
  // 未在配置中启用的付款方式（如关闭中的 PayPal）在读库前拒绝；已启用但缺配置的适配器仍按原顺序在选价后检查
  if (!ctx.enabledProviders.includes(input.provider))
    fail('BILLING_PROVIDER_DISABLED', 'Payment provider unavailable', 400)
  const account = await owner(ctx.db, input)
  // 结算币种只由服务端按界面语言（presentation 由路由按 returnTo 语言生成）与平台决定
  const { price, plan: selected } = await selectPrice(
    ctx,
    input.planPriceId,
    input.provider,
    currencyFor(input.presentation?.locale ?? 'en', input.provider),
    true,
    input.workspaceId,
  )
  const provider = providerFor(ctx, input.provider)
  const mode = selected.type === 'subscription' ? 'subscription' : 'one_time'
  if (mode === 'subscription') {
    const old = await locked(ctx, input, (tx) => current(tx, input.workspaceId))
    if (old) {
      if (old.provider === input.provider && provider.capabilities.changePlan)
        fail('BILLING_USE_CHANGE_PLAN', 'Use the subscription plan-change route')
      if (!input.confirmSwitch || input.expectedOldSubscriptionId !== old.id)
        fail(
          'BILLING_SWITCH_CONFIRMATION_REQUIRED',
          'Confirm replacement of the current subscription',
        )
      await cancelSubscription(ctx, { ...input, subscriptionId: old.id })
    }
    await locked(ctx, input, async (tx) => {
      if (await current(tx, input.workspaceId))
        fail(
          'BILLING_SUBSCRIPTION_CHANGED',
          'A renewing subscription appeared; reload before retrying',
        )
    })
  }
  const [customer] = await ctx.db
    .select()
    .from(billingCustomer)
    .where(
      and(
        eq(billingCustomer.workspaceId, input.workspaceId),
        eq(billingCustomer.provider, input.provider),
      ),
    )
  // 结账前先建好并记下空间的平台客户：第一笔还没入账时再结账，也用同一个客户。
  // 远端请求在事务外；记库在空间计费锁内，已有记录的以库里为准，并发两次结账只会落下一个客户。
  let providerCustomerId = customer?.providerCustomerId ?? null
  if (!providerCustomerId && provider.ensureCustomer) {
    const created = await provider.ensureCustomer({
      workspaceId: input.workspaceId,
      email: account.email,
    })
    providerCustomerId = await locked(ctx, input, async (tx) => {
      const [row] = await tx
        .select()
        .from(billingCustomer)
        .where(
          and(
            eq(billingCustomer.workspaceId, input.workspaceId),
            eq(billingCustomer.provider, input.provider),
          ),
        )
      if (row?.providerCustomerId) return row.providerCustomerId
      if (row)
        await tx
          .update(billingCustomer)
          .set({ providerCustomerId: created })
          .where(eq(billingCustomer.id, row.id))
      else
        await tx.insert(billingCustomer).values({
          workspaceId: input.workspaceId,
          provider: input.provider,
          providerCustomerId: created,
        })
      return created
    })
  }
  const result = await provider.createCheckout({
    workspaceId: input.workspaceId,
    userId: input.userId,
    price,
    mode,
    successUrl: input.successUrl,
    cancelUrl: input.cancelUrl,
    customerEmail: account.email,
    ...(providerCustomerId ? { providerCustomerId } : {}),
    idempotencyKey: `checkout:${input.workspaceId}:${input.idempotencyKey}`,
    ...(input.presentation && mode === 'one_time'
      ? {
          presentation: {
            brandName: input.presentation.brandName,
            locale: input.presentation.locale,
            description: input.presentation.describe({ credits: selected.credits }),
            ...(input.presentation.site ? { site: input.presentation.site } : {}),
            ...(input.presentation.statementDescriptorSuffix
              ? { statementDescriptorSuffix: input.presentation.statementDescriptorSuffix }
              : {}),
          },
        }
      : {}),
  })
  // PayPal returns an order ID; Stripe returns a session ID and is associated by webhook.
  if (mode === 'one_time' && provider.confirmCheckout) {
    await locked(ctx, input, async (tx) => {
      const [existing] = await tx
        .select()
        .from(purchase)
        .where(
          and(
            eq(purchase.provider, input.provider),
            eq(purchase.providerOrderId, result.providerRef),
          ),
        )
      if (
        existing &&
        (existing.workspaceId !== input.workspaceId ||
          existing.userId !== input.userId ||
          existing.planPriceId !== price.id)
      )
        fail('BILLING_PURCHASE_MISMATCH', 'Checkout order belongs to another purchase')
      if (!existing)
        await tx.insert(purchase).values({
          workspaceId: input.workspaceId,
          userId: input.userId,
          planId: selected.id,
          planPriceId: price.id,
          provider: input.provider,
          providerOrderId: result.providerRef,
          amount: price.amount,
          currency: price.currency,
        })
    })
  }
  return result
}

export async function cancelSubscription(ctx: BillingServiceContext, input: SubscriptionInput) {
  const sub = await ownedSubscription(ctx, input)
  if (sub.cancelAtPeriodEnd) return
  if (!['active', 'trialing', 'past_due', 'paused'].includes(sub.status))
    fail('BILLING_SUBSCRIPTION_NOT_CANCELABLE', 'Subscription cannot be canceled')
  const provider = providerFor(ctx, sub.provider)
  await provider.cancelSubscription(sub.providerSubscriptionId, { atPeriodEnd: true })
  if (sub.provider === 'paypal') {
    await locked(ctx, input, async (tx) => {
      unchanged(sub, await reload(tx, sub))
      await tx
        .update(subscription)
        .set({
          status: 'canceled',
          cancelAtPeriodEnd: true,
          // 这是一次新的取消：每日对账以前发过的取消不再挡它
          reconcileCancelRequestedAt: null,
          canceledAt: new Date(),
          lastEventAt: new Date(),
        })
        .where(and(eq(subscription.id, sub.id), eq(subscription.workspaceId, input.workspaceId)))
      const after = await reload(tx, sub)
      if (after)
        await auditSubscriptionChange(tx, sub, after, 'cancel', input.userId, input.ip ?? null)
    })
  } else
    await persistSnapshot(
      ctx,
      input,
      sub,
      await provider.getSubscription(sub.providerSubscriptionId),
      'cancel',
    )
}

export async function resumeSubscription(ctx: BillingServiceContext, input: SubscriptionInput) {
  const sub = await ownedSubscription(ctx, input)
  const provider = providerFor(ctx, sub.provider)
  if (!provider.resumeSubscription)
    fail('BILLING_RESUME_UNAVAILABLE', 'Provider cannot resume subscriptions', 400)
  await locked(ctx, input, async (tx) => {
    unchanged(sub, await reload(tx, sub))
    const winner = await current(tx, input.workspaceId)
    if (winner && winner.id !== sub.id)
      fail('BILLING_RENEWING_SUBSCRIPTION_EXISTS', 'Another subscription is renewing')
    if (!sub.cancelAtPeriodEnd || !sub.currentPeriodEnd || sub.currentPeriodEnd <= new Date())
      fail('BILLING_SUBSCRIPTION_NOT_RESUMABLE', 'Subscription cannot be resumed')
  })
  await provider.resumeSubscription(sub.providerSubscriptionId)
  const snapshot = await provider.getSubscription(sub.providerSubscriptionId)
  await persistSnapshot(ctx, input, sub, snapshot, 'resume')
}

export async function changePlan(
  ctx: BillingServiceContext,
  input: SubscriptionInput & { planPriceId: string },
) {
  const sub = await ownedSubscription(ctx, input)
  const [old] = await ctx.db
    .select({ plan, price: planPrice })
    .from(planPrice)
    .innerJoin(plan, eq(planPrice.planId, plan.id))
    .where(eq(planPrice.id, sub.planPriceId))
  if (!old) fail('BILLING_PRICE_UNAVAILABLE', 'Current price unavailable')
  const currency = enabledCurrency(old.price.currency)
  if (!currency) fail('BILLING_PRICE_UNAVAILABLE', 'Current price currency unavailable')
  // Stripe 不允许同一客户的订阅混用币种（design D7）：换档沿用当前订阅的币种，不按界面语言选，
  // 同币种的目标价格缺失时明确报错，不回退其他币种。
  const { price, plan: target } = await selectPrice(
    ctx,
    input.planPriceId,
    sub.provider,
    currency,
    false,
  )
  if (target.type !== 'subscription')
    fail('BILLING_PRICE_UNAVAILABLE', 'A subscription price is required', 400)
  const provider = providerFor(ctx, sub.provider)
  if (!provider.capabilities.changePlan || !provider.changePlan)
    return {
      status: 'checkout_required' as const,
      expectedOldSubscriptionId: sub.id,
      planPriceId: price.id,
      provider: sub.provider,
    }
  await locked(ctx, input, async (tx) => {
    unchanged(sub, await reload(tx, sub))
    if ((await current(tx, input.workspaceId))?.id !== sub.id || sub.cancelAtPeriodEnd)
      fail('BILLING_SUBSCRIPTION_CHANGED', 'Change the current renewing subscription')
  })
  if (price.id === sub.planPriceId) return { status: 'unchanged' as const }
  // 月付与年付互换一律在当前周期结束时生效：立即切换会按新周期开出调整账单，
  // 年付款无法按续费入账。同周期内按档位排序：升级立即生效，降级周期末生效。
  const atPeriodEnd = price.interval !== old.price.interval || target.sort < old.plan.sort
  await provider.changePlan(sub.providerSubscriptionId, price, { atPeriodEnd })
  if (!atPeriodEnd)
    await persistSnapshot(
      ctx,
      input,
      sub,
      await provider.getSubscription(sub.providerSubscriptionId),
      'change',
    )
  return { status: atPeriodEnd ? ('scheduled' as const) : ('changed' as const) }
}

export async function getPortalUrl(
  ctx: BillingServiceContext,
  input: SubscriptionInput & { returnUrl: string },
) {
  const sub = await ownedSubscription(ctx, input)
  const provider = providerFor(ctx, sub.provider)
  if (!provider.capabilities.portal || !provider.getPortalUrl)
    fail('BILLING_PORTAL_UNAVAILABLE', 'Provider has no customer portal', 400)
  // 门户打开这条订阅在平台上实际所属的客户：修复前入账前连续结账可能给空间留下第二个客户，
  // 订阅挂在第二个客户上时，空间默认客户的门户里看不到它。客户记在别的空间名下时拒绝。
  const remote = await provider.getSubscription(sub.providerSubscriptionId)
  if (remote.providerCustomerId) {
    const [other] = await ctx.db
      .select({ id: billingCustomer.id })
      .from(billingCustomer)
      .where(
        and(
          eq(billingCustomer.provider, sub.provider),
          eq(billingCustomer.providerCustomerId, remote.providerCustomerId),
          ne(billingCustomer.workspaceId, input.workspaceId),
        ),
      )
    if (other) fail('BILLING_CUSTOMER_NOT_FOUND', 'Billing customer unavailable', 404)
    return provider.getPortalUrl(remote.providerCustomerId, input.returnUrl)
  }
  const [customer] = await ctx.db
    .select()
    .from(billingCustomer)
    .where(
      and(
        eq(billingCustomer.workspaceId, input.workspaceId),
        eq(billingCustomer.provider, sub.provider),
      ),
    )
  if (!customer?.providerCustomerId)
    fail('BILLING_CUSTOMER_NOT_FOUND', 'Billing customer unavailable', 404)
  return provider.getPortalUrl(customer.providerCustomerId, input.returnUrl)
}

/**
 * 不依赖用户身份的 capture：返回页（已校验 owner）与后台补 capture 共用。
 * 两处使用同一幂等键 `capture:${purchase.id}`，并发或重复触发时 PayPal 只扣款一次；
 * 积分只由验签后的付款回调发放，这里不写账务。
 */
export async function capturePurchase(
  ctx: BillingServiceContext,
  pending: Pick<Purchase, 'id' | 'provider' | 'providerOrderId' | 'status'>,
) {
  const provider = providerFor(ctx, pending.provider)
  if (!provider.confirmCheckout)
    fail('BILLING_CONFIRM_UNAVAILABLE', 'Provider has no capture operation', 400)
  if (pending.status === 'paid') return
  if (pending.status !== 'pending')
    fail('BILLING_PURCHASE_NOT_PENDING', 'Purchase cannot be captured')
  try {
    await provider.confirmCheckout(pending.providerOrderId, {
      idempotencyKey: `capture:${pending.id}`,
    })
  } catch (error) {
    // 可恢复的拒付转为业务错误，retryUrl 只含订单 ID 与环境，不含平台响应正文
    if (error instanceof PaymentDeclinedError)
      throw new AppError('BILLING_PAYMENT_DECLINED', 'Payment method declined', {
        status: 402,
        details: { retryUrl: error.retryUrl },
      })
    throw error
  }
}

export async function confirmCheckout(
  ctx: BillingServiceContext,
  input: BillingActor & { provider: PaymentProviderId; providerRef: string },
) {
  await owner(ctx.db, input)
  const provider = providerFor(ctx, input.provider)
  if (!provider.confirmCheckout)
    fail('BILLING_CONFIRM_UNAVAILABLE', 'Provider has no capture operation', 400)
  const [owned] = await ctx.db
    .select()
    .from(purchase)
    .where(
      and(
        eq(purchase.workspaceId, input.workspaceId),
        eq(purchase.userId, input.userId),
        eq(purchase.provider, input.provider),
        eq(purchase.providerOrderId, input.providerRef),
      ),
    )
  if (!owned) fail('BILLING_PURCHASE_NOT_FOUND', 'Purchase unavailable', 404)
  await capturePurchase(ctx, owned)
}
