import type { PlanPrice } from '@xuanxue/db/schema'
import { AppError } from '@xuanxue/shared'
import { log } from '@xuanxue/shared/log'
import Stripe from 'stripe'
import { assertMinorAmount, enabledCurrency } from '../currency.ts'
import {
  CatalogMappingConflictError,
  type CheckoutInput,
  type PaymentProvider,
  type PlanSyncInput,
  type PlanSyncResult,
  type RefundInput,
} from '../provider.ts'
import {
  canonicalProductId,
  isLocalizedPackLocale,
  LOCAL_CURRENCY_LOCALE,
  LOCALIZED_PACK_LOCALES,
  type LocalizedPackLocale,
  localizedLookupKey,
  localizedPackDescription,
  localizedPackName,
  localizedProductId,
} from './localized.ts'
import { parseStripeMetadata } from './metadata.ts'
import { stripeCancelsAtPeriodEnd } from './snapshots.ts'

export type StripeOperations = Required<
  Pick<
    PaymentProvider,
    | 'createCheckout'
    | 'getPortalUrl'
    | 'cancelSubscription'
    | 'resumeSubscription'
    | 'changePlan'
    | 'refund'
    | 'syncPlan'
  >
>

function priceId(price: PlanPrice): string {
  if (price.provider !== 'stripe' || !price.active || !price.providerPriceId.startsWith('price_')) {
    throw new Error('Expected an active Stripe price mapping')
  }
  return price.providerPriceId
}

function requestOptions(idempotencyKey: string): Stripe.RequestOptions {
  if (!idempotencyKey.trim() || idempotencyKey.length > 255) {
    throw new Error('A nonempty stable idempotency key of at most 255 characters is required')
  }
  return { idempotencyKey }
}

const STRIPE_LOCALES: Record<string, Stripe.Checkout.SessionCreateParams.Locale> = {
  en: 'en',
  'zh-Hant': 'zh-TW',
  'zh-Hans': 'zh',
  ko: 'ko',
}

/**
 * 一次性付款的站点展示：两站共用一个 Stripe 账户与同一组价格，页头名称、语言、付款说明、
 * 卡账单后缀与站点元数据按请求站点区分；订阅不使用（商品名与发票由 Price 决定）。
 */
function stripePresentation(input: CheckoutInput) {
  const shown = input.mode === 'one_time' ? input.presentation : undefined
  if (!shown) return { session: {}, intent: {}, metadata: {} }
  const locale = STRIPE_LOCALES[shown.locale]
  return {
    session: {
      ...(shown.brandName ? { branding_settings: { display_name: shown.brandName } } : {}),
      ...(locale ? { locale } : {}),
    },
    intent: {
      ...(shown.description ? { description: shown.description } : {}),
      ...(shown.statementDescriptorSuffix
        ? { statement_descriptor_suffix: shown.statementDescriptorSuffix }
        : {}),
    },
    metadata: shown.site ? { site: shown.site } : {},
  }
}

/**
 * 一次性积分包按展示语言选用本地化价格（商品行显示本地化商品名）。查不到、元数据或金额不符、
 * 查询出错时都回退到规范价格：先部署代码、后跑同步也安全，且不因展示问题阻断付款。
 */
async function checkoutPrice(stripe: Stripe, input: CheckoutInput): Promise<string> {
  const canonical = priceId(input.price)
  // TWD / KRW 行本身就是挂在本地化商品上的独立 Price（localize-checkout-currency D1），直接使用、不查 lookup_key
  if (input.price.currency.toUpperCase() !== 'USD') return canonical
  const locale = input.mode === 'one_time' ? input.presentation?.locale : undefined
  if (!locale || !isLocalizedPackLocale(locale)) return canonical
  try {
    const found = await stripe.prices.list({
      lookup_keys: [localizedLookupKey(input.price.id, locale)],
      active: true,
      limit: 1,
    })
    const localized = found.data[0]
    if (
      localized &&
      localized.type === 'one_time' &&
      localized.metadata.planPriceId === input.price.id &&
      localized.metadata.canonicalPriceId === canonical &&
      localized.unit_amount === input.price.amount &&
      localized.currency === input.price.currency.toLowerCase()
    ) {
      return localized.id
    }
    if (localized) log.warn('billing.stripe_localized_price_mismatch', { locale })
  } catch {
    // Stripe 错误可能含请求细节，只记录固定字段
    log.warn('billing.stripe_localized_price_lookup_failed', { locale })
  }
  return canonical
}

export async function createStripeCheckout(stripe: Stripe, input: CheckoutInput) {
  const options = requestOptions(input.idempotencyKey)
  const metadata = parseStripeMetadata({
    workspaceId: input.workspaceId,
    planPriceId: input.price.id,
    userId: input.userId,
  })
  if (!metadata) throw new Error('Checkout source metadata must contain UUIDs')
  if ((input.mode === 'subscription') !== (input.price.interval !== null)) {
    throw new Error('Checkout mode must match the price interval')
  }
  const shown = stripePresentation(input)
  const linePrice = await checkoutPrice(stripe, input)
  const session = await stripe.checkout.sessions
    .create(
      {
        mode: input.mode === 'one_time' ? 'payment' : 'subscription',
        ...shown.session,
        // 模板不由 Stripe 代销，避免账户默认的 Managed Payments 改变结算模式。
        managed_payments: { enabled: false },
        // 结算币种由服务端按界面语言选定价格行：关闭 Adaptive Pricing，避免 Stripe 按买家所在地再换算币种扣款。
        adaptive_pricing: { enabled: false },
        line_items: [{ price: linePrice, quantity: 1 }],
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        ...(input.providerCustomerId
          ? { customer: input.providerCustomerId }
          : {
              customer_email: input.customerEmail,
              ...(input.mode === 'one_time' ? { customer_creation: 'always' as const } : {}),
            }),
        metadata: { ...metadata, ...shown.metadata },
        ...(input.mode === 'subscription'
          ? { subscription_data: { metadata: { ...metadata } } }
          : {
              payment_intent_data: {
                ...shown.intent,
                metadata: { ...metadata, ...shown.metadata },
              },
            }),
      },
      options,
    )
    .catch((error: unknown) => {
      if (
        error instanceof Stripe.errors.StripeInvalidRequestError &&
        error.message === 'You cannot combine currencies on a single customer.'
      ) {
        throw new AppError(
          'BILLING_CURRENCY_CONFLICT',
          'The current billing customer requires a different subscription currency',
          { status: 409, cause: error },
        )
      }
      throw error
    })
  if (!session.url) throw new Error('Stripe hosted Checkout session has no URL')
  return { url: session.url, providerRef: session.id }
}

function objectId(object: string | { id: string }): string {
  return typeof object === 'string' ? object : object.id
}

async function releaseSchedule(stripe: Stripe, subscription: Stripe.Subscription) {
  if (subscription.schedule) {
    // Cancellation and an immediate change supersede a pending downgrade.
    await stripe.subscriptionSchedules.release(objectId(subscription.schedule))
  }
}

type Phase = Stripe.SubscriptionScheduleUpdateParams.Phase

function phaseDiscount(discount: Stripe.SubscriptionSchedule.Phase.Discount) {
  if (discount.discount) return { discount: objectId(discount.discount) }
  if (discount.promotion_code) return { promotion_code: objectId(discount.promotion_code) }
  if (discount.coupon) return { coupon: objectId(discount.coupon) }
  throw new Error('Stripe schedule discount has no reference')
}

/** Stripe unsets omitted phase settings on update; explicitly preserve existing billing terms. */
function phaseSettings(phase: Stripe.SubscriptionSchedule.Phase): Omit<Phase, 'items'> {
  const invoice = phase.invoice_settings
  return {
    ...(phase.application_fee_percent === null
      ? {}
      : { application_fee_percent: phase.application_fee_percent }),
    ...(phase.automatic_tax
      ? {
          automatic_tax: {
            enabled: phase.automatic_tax.enabled,
            ...(phase.automatic_tax.liability
              ? {
                  liability: {
                    type: phase.automatic_tax.liability.type,
                    ...(phase.automatic_tax.liability.account
                      ? { account: objectId(phase.automatic_tax.liability.account) }
                      : {}),
                  },
                }
              : {}),
          },
        }
      : {}),
    ...(phase.billing_cycle_anchor ? { billing_cycle_anchor: phase.billing_cycle_anchor } : {}),
    ...(phase.billing_thresholds
      ? {
          billing_thresholds: {
            ...(phase.billing_thresholds.amount_gte === null
              ? {}
              : { amount_gte: phase.billing_thresholds.amount_gte }),
            ...(phase.billing_thresholds.reset_billing_cycle_anchor === null
              ? {}
              : {
                  reset_billing_cycle_anchor: phase.billing_thresholds.reset_billing_cycle_anchor,
                }),
          },
        }
      : {}),
    ...(phase.collection_method ? { collection_method: phase.collection_method } : {}),
    currency: phase.currency,
    ...(phase.default_payment_method
      ? { default_payment_method: objectId(phase.default_payment_method) }
      : {}),
    default_tax_rates: phase.default_tax_rates?.map((rate) => rate.id) ?? [],
    ...(phase.description ? { description: phase.description } : {}),
    discounts: phase.discounts.map(phaseDiscount),
    ...(invoice
      ? {
          invoice_settings: {
            ...(invoice.account_tax_ids
              ? { account_tax_ids: invoice.account_tax_ids.map(objectId) }
              : {}),
            ...(invoice.custom_fields ? { custom_fields: invoice.custom_fields } : {}),
            ...(invoice.days_until_due === null ? {} : { days_until_due: invoice.days_until_due }),
            ...(invoice.description ? { description: invoice.description } : {}),
            ...(invoice.footer ? { footer: invoice.footer } : {}),
            ...(invoice.issuer
              ? {
                  issuer: {
                    type: invoice.issuer.type,
                    ...(invoice.issuer.account
                      ? { account: objectId(invoice.issuer.account) }
                      : {}),
                  },
                }
              : {}),
          },
        }
      : {}),
    ...(phase.on_behalf_of ? { on_behalf_of: objectId(phase.on_behalf_of) } : {}),
    ...(phase.transfer_data
      ? {
          transfer_data: {
            destination: objectId(phase.transfer_data.destination),
            ...(phase.transfer_data.amount_percent === null
              ? {}
              : { amount_percent: phase.transfer_data.amount_percent }),
          },
        }
      : {}),
  }
}

export async function cancelStripeSubscription(
  stripe: Stripe,
  subId: string,
  opts: { atPeriodEnd: boolean },
): Promise<void> {
  const subscription = await stripe.subscriptions.retrieve(subId)
  await releaseSchedule(stripe, subscription)
  if (opts.atPeriodEnd) await stripe.subscriptions.update(subId, { cancel_at_period_end: true })
  else await stripe.subscriptions.cancel(subId, { invoice_now: false, prorate: false })
}

/**
 * Restore a period-end cancellation; an already canceled subscription cannot be restored.
 * Customer Portal 以 cancel_at 表达周期末取消，cancel_at_period_end=false 无法清除它，
 * 需按 Stripe 约定传空字符串清空 cancel_at；API 形态仍只撤销 cancel_at_period_end。
 */
export async function resumeStripeSubscription(stripe: Stripe, subId: string): Promise<void> {
  const subscription = await stripe.subscriptions.retrieve(subId)
  const item = subscription.items.data[0]
  const portalStyle =
    !subscription.cancel_at_period_end &&
    item !== undefined &&
    stripeCancelsAtPeriodEnd(subscription, item.current_period_end)
  await stripe.subscriptions.update(
    subId,
    portalStyle ? { cancel_at: '' } : { cancel_at_period_end: false },
  )
}

export async function changeStripePlan(
  stripe: Stripe,
  subId: string,
  newPrice: PlanPrice,
  opts: { atPeriodEnd: boolean },
): Promise<void> {
  const target = priceId(newPrice)
  if (!newPrice.interval) throw new Error('Subscription changes require a recurring price')
  const subscription = await stripe.subscriptions.retrieve(subId)
  const item = subscription.items.data[0]
  if (!item || subscription.items.has_more || subscription.items.data.length !== 1) {
    throw new Error('Plan changes require a single subscription item')
  }
  if (subscription.pending_update) throw new Error('Subscription has a pending payment update')
  if (stripeCancelsAtPeriodEnd(subscription, item.current_period_end))
    throw new Error('Resume the subscription before changing plan')
  const metadata = { ...subscription.metadata, planPriceId: newPrice.id }
  const intervalChange = item.price.recurring?.interval !== newPrice.interval
  if (!opts.atPeriodEnd) {
    await releaseSchedule(stripe, subscription)
    await stripe.subscriptions.update(subId, {
      items: [{ id: item.id, price: target, quantity: item.quantity ?? 1 }],
      metadata,
      proration_behavior: 'always_invoice',
      payment_behavior: 'error_if_incomplete',
    })
    // Credit grants are exclusively the verified payment-event consumer's responsibility.
    return
  }
  const schedule = subscription.schedule
    ? await stripe.subscriptionSchedules.retrieve(objectId(subscription.schedule))
    : // SDK request keys cover network retries. A later cancel/resume/downgrade must
      // create a fresh schedule rather than replaying a previously released one.
      await stripe.subscriptionSchedules.create({ from_subscription: subId })
  if (schedule.phases.length > 1 && schedule.metadata?.saasManaged !== 'plan_change') {
    throw new Error('Cannot replace an externally managed subscription schedule')
  }
  const current = schedule.phases.find(
    (phase) => phase.start_date === schedule.current_phase?.start_date,
  )
  if (!current) throw new Error('Stripe schedule has no current phase')
  const common = phaseSettings(current)
  const phaseItem = current.items[0]
  if (!phaseItem || current.items.length !== 1) throw new Error('Schedule must have a single item')
  const itemSettings = {
    quantity: item.quantity ?? 1,
    metadata: { ...phaseItem.metadata },
    discounts: phaseItem.discounts.map(phaseDiscount),
    tax_rates: phaseItem.tax_rates?.map((rate) => rate.id) ?? [],
    ...(phaseItem.billing_thresholds?.usage_gte == null
      ? {}
      : {
          billing_thresholds: { usage_gte: phaseItem.billing_thresholds.usage_gte },
        }),
  }
  await stripe.subscriptionSchedules.update(schedule.id, {
    end_behavior: 'release',
    metadata: { saasManaged: 'plan_change' },
    proration_behavior: 'none',
    phases: [
      {
        ...common,
        start_date: current.start_date,
        end_date: item.current_period_end,
        items: [{ ...itemSettings, price: item.price.id }],
        add_invoice_items: current.add_invoice_items.map((invoiceItem) => ({
          price: objectId(invoiceItem.price),
          ...(invoiceItem.quantity === null ? {} : { quantity: invoiceItem.quantity }),
          ...(invoiceItem.discountable === null ? {} : { discountable: invoiceItem.discountable }),
          discounts: invoiceItem.discounts.map(phaseDiscount),
          metadata: { ...invoiceItem.metadata },
          period: invoiceItem.period,
          tax_rates: invoiceItem.tax_rates?.map((rate) => rate.id) ?? [],
        })),
        metadata: { ...subscription.metadata },
        proration_behavior: 'none',
        ...(current.trial_end ? { trial_end: current.trial_end } : {}),
        ...(current.trial ? { trial: true } : {}),
      },
      {
        ...common,
        start_date: item.current_period_end,
        duration: { interval: newPrice.interval, interval_count: 1 },
        items: [{ ...itemSettings, price: target }],
        metadata,
        proration_behavior: 'none',
        // 月付↔年付：默认锚点在不按比例结算时沿用原锚点、把当前周期直接延长为新周期且不开票；
        // 从新阶段起点重置锚点，周期末才会按新价格开出整周期发票（同周期降级保持原锚点）。
        ...(intervalChange ? { billing_cycle_anchor: 'phase_start' as const } : {}),
      },
    ],
  })
}

export async function refundStripePayment(stripe: Stripe, input: RefundInput) {
  const options = requestOptions(input.idempotencyKey)
  if (input.amount !== undefined && (!Number.isSafeInteger(input.amount) || input.amount <= 0)) {
    throw new Error('Refund amount must be a positive integer in the smallest currency unit')
  }
  const refund = await stripe.refunds.create(
    {
      payment_intent: input.providerPaymentId,
      ...(input.amount === undefined ? {} : { amount: input.amount }),
    },
    options,
  )
  return { providerRefundId: refund.id }
}

function isMissing(error: unknown): boolean {
  return (
    error instanceof Stripe.errors.StripeInvalidRequestError && error.code === 'resource_missing'
  )
}

async function ensureCanonicalProduct(stripe: Stripe, input: PlanSyncInput): Promise<string> {
  const productId = canonicalProductId(input.plan.id)
  try {
    await stripe.products.retrieve(productId)
  } catch (error) {
    if (!isMissing(error)) throw error
    await stripe.products.create(
      {
        id: productId,
        name: input.plan.name,
        metadata: { planId: input.plan.id },
      },
      { idempotencyKey: `saas:product:${input.plan.id}` },
    )
  }
  return productId
}

/** 按确定的商品 ID 幂等补齐本地化商品；已存在时核对归属，不一致即报错 */
async function ensureLocalizedProduct(
  stripe: Stripe,
  input: PlanSyncInput,
  locale: LocalizedPackLocale,
  name: string,
): Promise<string> {
  const productId = localizedProductId(input.plan.id, locale)
  const description =
    input.plan.credits === undefined
      ? undefined
      : localizedPackDescription(input.plan.credits, locale, input.plan.type)
  try {
    const product = await stripe.products.retrieve(productId)
    if (product.metadata.planId !== input.plan.id || product.metadata.locale !== locale)
      throw new Error('Localized Stripe product does not match the local plan')
  } catch (error) {
    if (!isMissing(error)) throw error
    await stripe.products.create(
      {
        id: productId,
        name,
        ...(description ? { description } : {}),
        metadata: { planId: input.plan.id, locale },
      },
      { idempotencyKey: `saas:product:${input.plan.id}:${locale}` },
    )
  }
  return productId
}

/**
 * 每个 plan_price 行在 Stripe 上的长期查找键（规范 USD 价格与 TWD / KRW / JPY 本地币种价格都用）：
 * Stripe 已建好、本地回写没提交且幂等记录已过期时，重跑按它找回已建的价格，不会多建。
 * 本地化积分包变体用 `xuanxue_<plan_price.id>_<语言>`（localized.ts）；这里多一段 `plan_price_`，
 * 而 plan_price.id 是 UUID（十六进制与横线），两种格式不会相同。
 */
export const stripeLookupKey = (planPriceId: string) => `xuanxue_plan_price_${planPriceId}`

/** 同步后的远端价格：active 为 Stripe 上是否仍可售（已归档为 false） */
interface SyncedPrice {
  id: string
  active: boolean
}

/**
 * 远端价格与本地价格逐项一致：金额、币种、周期与本地标识；
 * 给出 product / currencyMetadata 时同时核对所属商品与币种元数据（本地币种价格）。
 */
function assertSamePrice(
  existing: Stripe.Price,
  input: PlanSyncInput,
  expected: { product?: string; currencyMetadata?: string } = {},
) {
  if (
    (expected.product !== undefined && objectId(existing.product) !== expected.product) ||
    existing.unit_amount !== input.price.amount ||
    existing.currency !== input.price.currency.toLowerCase() ||
    (existing.recurring?.interval ?? null) !== input.price.interval ||
    (existing.recurring?.interval_count ?? 1) !== 1 ||
    existing.metadata.planId !== input.plan.id ||
    existing.metadata.planPriceId !== input.price.id ||
    (expected.currencyMetadata !== undefined &&
      existing.metadata.currency !== expected.currencyMetadata)
  ) {
    throw new Error('Immutable Stripe price mapping does not match the local price')
  }
}

/**
 * 在售与已归档的价格都要查（两种状态分别显式查，与模板 #635 一致），逐页查完；
 * 匹配项按远端编号并入 found（去重），收集到两条不同价格就停，交给调用方判定冲突。
 */
async function collectPrices(
  stripe: Stripe,
  params: Stripe.PriceListParams,
  match: (price: Stripe.Price) => boolean,
  found: Map<string, Stripe.Price>,
): Promise<void> {
  for (const active of [true, false]) {
    let startingAfter: string | undefined
    for (;;) {
      const page = await stripe.prices.list({
        ...params,
        active,
        limit: 100,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      })
      for (const price of page.data) {
        if (!match(price)) continue
        found.set(price.id, price)
        if (found.size > 1) return
      }
      const last = page.data.at(-1)
      if (!page.has_more || !last) break
      startingAfter = last.id
    }
  }
}

/**
 * 找回远端已建的价格：按查找键与按确定商品 + 本地标识元数据两种查法都查，结果按远端编号合并去重；
 * 在售与已归档都算。合并后多于一条时停下让人核对（不静默选一条）。
 */
async function findExistingPrice(
  stripe: Stripe,
  input: PlanSyncInput,
  query: { lookupKey: string; product: string; match: (price: Stripe.Price) => boolean },
): Promise<Stripe.Price | null> {
  const found = new Map<string, Stripe.Price>()
  await collectPrices(stripe, { lookup_keys: [query.lookupKey] }, () => true, found)
  if (found.size <= 1)
    await collectPrices(
      stripe,
      { product: query.product },
      (price) => price.metadata.planId === input.plan.id && query.match(price),
      found,
    )
  if (found.size > 1)
    throw new CatalogMappingConflictError({
      provider: 'stripe',
      planPriceId: input.price.id,
      container: query.product,
      candidates: [...found.keys()],
    })
  return found.values().next().value ?? null
}

/**
 * 本地还是占位时找回远端已建的价格（Stripe 已建好、本地回写没提交，且幂等记录可能已过期）：
 * 查找键与商品元数据两种查法合并；找到已归档的保留原编号（调用方据 active=false 让本地保持停用）。
 */
async function findCreatedPrice(
  stripe: Stripe,
  input: PlanSyncInput,
  expected: { product: string; currencyMetadata?: string },
): Promise<SyncedPrice | null> {
  const candidate = await findExistingPrice(stripe, input, {
    lookupKey: stripeLookupKey(input.price.id),
    product: expected.product,
    match: (price) => price.metadata.planPriceId === input.price.id,
  })
  if (!candidate) return null
  assertSamePrice(candidate, input, expected)
  return { id: candidate.id, active: candidate.active }
}

async function syncCanonicalPrice(stripe: Stripe, input: PlanSyncInput): Promise<SyncedPrice> {
  const options = requestOptions(input.idempotencyKey)
  if (input.providerPriceId) {
    const existing = await stripe.prices.retrieve(input.providerPriceId)
    assertSamePrice(existing, input)
    return { id: existing.id, active: existing.active }
  }
  const created = await findCreatedPrice(stripe, input, {
    product: canonicalProductId(input.plan.id),
  })
  if (created) return created
  const productId = await ensureCanonicalProduct(stripe, input)
  const price = await stripe.prices.create(
    {
      product: productId,
      currency: input.price.currency.toLowerCase(),
      unit_amount: input.price.amount,
      active: input.plan.active && input.price.active,
      // 查找键唯一：并发重跑时第二条创建被 Stripe 拒绝，不会多建；不传 transfer_lookup_key，绝不从别的价格转走
      lookup_key: stripeLookupKey(input.price.id),
      ...(input.price.interval ? { recurring: { interval: input.price.interval } } : {}),
      metadata: { planId: input.plan.id, planPriceId: input.price.id },
    },
    options,
  )
  return { id: price.id, active: price.active }
}

/**
 * 为积分包补齐各非英文语言的本地化 Product + Price（金额与规范价格相同），返回给执行人的提示。
 * 已有变体按查找键与本地化商品 + 元数据（planId、planPriceId、locale）两种查法合并找回，在售与已归档都查：
 * 只核对（含 canonicalPriceId），不一致即报错，绝不改指向；没有查找键的旧变体保留原编号并提示人工补键，
 * 不建副本、不转走查找键；多个候选时停下让人核对。规范价格已归档时不补建缺少的变体。
 * 本地仍只记录规范价格，订阅价格不受影响。由同步在写回规范价格之后调用。
 */
async function syncLocalizedPackPrices(
  stripe: Stripe,
  input: PlanSyncInput,
  canonical: SyncedPrice,
): Promise<string[]> {
  const warnings: string[] = []
  const canonicalPriceId = canonical.id
  const currency = input.price.currency.toLowerCase()
  for (const locale of LOCALIZED_PACK_LOCALES) {
    const name = localizedPackName(input.plan.key, locale)
    if (!name) continue
    // 规范价格已归档时只核对已有变体，不补建商品或价格
    const productId = canonical.active
      ? await ensureLocalizedProduct(stripe, input, locale, name)
      : localizedProductId(input.plan.id, locale)
    const lookupKey = localizedLookupKey(input.price.id, locale)
    const existing = await findExistingPrice(stripe, input, {
      lookupKey,
      product: productId,
      match: (price) =>
        price.metadata.planPriceId === input.price.id && price.metadata.locale === locale,
    })
    if (existing) {
      if (
        objectId(existing.product) !== productId ||
        existing.type !== 'one_time' ||
        existing.unit_amount !== input.price.amount ||
        existing.currency !== currency ||
        existing.metadata.planId !== input.plan.id ||
        existing.metadata.planPriceId !== input.price.id ||
        existing.metadata.canonicalPriceId !== canonicalPriceId ||
        existing.metadata.locale !== locale
      ) {
        throw new Error('Localized Stripe price does not match the canonical price')
      }
      if (existing.lookup_key !== lookupKey)
        warnings.push(
          `stripe localized price ${existing.id} (${locale}) has no lookup key; kept as is and Checkout falls back to the English product. Verify it in the Stripe dashboard, then set its lookup key to ${lookupKey}.`,
        )
      else if (!existing.active)
        warnings.push(
          `stripe localized price ${existing.id} (${locale}) is archived; Checkout falls back to the English product until it is reactivated.`,
        )
      continue
    }
    if (!canonical.active) continue
    await stripe.prices.create(
      {
        product: productId,
        currency,
        unit_amount: input.price.amount,
        active: input.plan.active && input.price.active,
        lookup_key: lookupKey,
        metadata: {
          planId: input.plan.id,
          planPriceId: input.price.id,
          canonicalPriceId,
          locale,
        },
      },
      requestOptions(`${input.idempotencyKey}:${locale}`),
    )
  }
  return warnings
}

/**
 * TWD / KRW / JPY 价格行（localize-checkout-currency D1）：每行对应 Stripe 上一个独立 Price，挂在该币种所服务语言的
 * 本地化商品上（套餐有译名时，含订阅 plus / premium；没有译名的套餐挂规范商品）。本地 plan_price 直接记录该 Price，
 * 结账不经 lookup_key 还原；查找键只用于同步找回已建的价格。已映射的 Price 只核对，不一致即报错，绝不改价或改指向。
 * 每行是独立的 plan_price，由同步逐行写回，不依赖规范价格的结果。
 */
async function syncLocalCurrencyPrice(stripe: Stripe, input: PlanSyncInput): Promise<SyncedPrice> {
  const currency = enabledCurrency(input.price.currency)
  if (!currency || currency === 'USD') throw new Error('Expected a local-currency price')
  assertMinorAmount(input.price.amount, currency)
  const locale = LOCAL_CURRENCY_LOCALE[currency]
  // 积分包与有译名的订阅（plus / premium）都挂本地化商品；没有译名的套餐挂规范商品
  const name = localizedPackName(input.plan.key, locale)
  const expected = {
    product: name ? localizedProductId(input.plan.id, locale) : canonicalProductId(input.plan.id),
    currencyMetadata: currency,
  }
  if (input.providerPriceId) {
    const existing = await stripe.prices.retrieve(input.providerPriceId)
    assertSamePrice(existing, input, expected)
    return { id: existing.id, active: existing.active }
  }
  const created = await findCreatedPrice(stripe, input, expected)
  if (created) return created
  const productId = name
    ? await ensureLocalizedProduct(stripe, input, locale, name)
    : await ensureCanonicalProduct(stripe, input)
  const price = await stripe.prices.create(
    {
      product: productId,
      currency: currency.toLowerCase(),
      unit_amount: input.price.amount,
      active: input.plan.active && input.price.active,
      lookup_key: stripeLookupKey(input.price.id),
      ...(input.price.interval ? { recurring: { interval: input.price.interval } } : {}),
      metadata: { planId: input.plan.id, planPriceId: input.price.id, currency, locale },
    },
    requestOptions(input.idempotencyKey),
  )
  return { id: price.id, active: price.active }
}

export async function syncStripePlan(
  stripe: Stripe,
  input: PlanSyncInput,
): Promise<PlanSyncResult> {
  requestOptions(input.idempotencyKey)
  if ((input.plan.type === 'subscription') !== (input.price.interval !== null)) {
    throw new Error('Plan type must match the price interval')
  }
  if (input.price.currency.toUpperCase() !== 'USD') {
    const local = await syncLocalCurrencyPrice(stripe, input)
    return { providerPriceId: local.id, active: local.active }
  }
  const canonical = await syncCanonicalPrice(stripe, input)
  const result = { providerPriceId: canonical.id, active: canonical.active }
  // 本地化变体在同步写回规范价格（含停用与提示）之后再处理，变体异常不挡住规范价格的状态
  if (input.plan.type !== 'credit_pack' || input.price.interval !== null) return result
  return { ...result, completeVariants: () => syncLocalizedPackPrices(stripe, input, canonical) }
}

/** Compose these operations with retrieval and verification in the next adapter slice. */
export function createStripeOperations(stripe: Stripe): StripeOperations {
  return {
    createCheckout: (input) => createStripeCheckout(stripe, input),
    getPortalUrl: async (customerId, returnUrl) =>
      (await stripe.billingPortal.sessions.create({ customer: customerId, return_url: returnUrl }))
        .url,
    cancelSubscription: (subId, opts) => cancelStripeSubscription(stripe, subId, opts),
    resumeSubscription: (subId) => resumeStripeSubscription(stripe, subId),
    changePlan: (subId, newPrice, opts) => changeStripePlan(stripe, subId, newPrice, opts),
    refund: (input) => refundStripePayment(stripe, input),
    syncPlan: (input) => syncStripePlan(stripe, input),
  }
}
