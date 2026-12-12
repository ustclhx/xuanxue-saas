import { createMiddleware, createServerFn } from '@tanstack/react-start'
import { getRequest, setResponseStatus } from '@tanstack/react-start/server'
import {
  cancelSubscription,
  changePlan,
  confirmCheckout,
  createCheckout,
  createPaymentRuntime,
  getPortalUrl,
  resumeSubscription,
} from '@xuanxue/billing'
import { getDailyCreditsClaim } from '@xuanxue/credits'
import type { Database } from '@xuanxue/db'
import { AppError } from '@xuanxue/shared'
import { log } from '@xuanxue/shared/log'
import { z } from 'zod'
import { m } from '../../paraglide/messages.js'
import { getLocale, type Locale } from '../../paraglide/runtime.js'
import { withBilling, withCredits } from '../../server/feature-gates.ts'
import { withAccountUser, withRealSession, withWorkspace } from '../../server/middleware.ts'
import { getWebRuntime } from '../../server/runtime.ts'
import { templateConfig } from '../../server/template-config.ts'
import { safeReturnPath } from '../site/return-path.ts'
import { requestSiteOrigin } from '../site/site.ts'
import { checkoutPresentation } from './checkout-presentation.ts'
import {
  checkoutReceived,
  creditPageSchema,
  customerBilling,
  customerCatalog,
  customerUsage,
} from './customer-data.ts'
import { readinessOrClosed } from './payment-readiness.server.ts'

const workspace = z.object({ slug: z.string().min(1).max(64) })
const provider = z.enum(['stripe', 'paypal', 'creem', 'paddle', 'polar'])
function paymentRuntime(db: Database) {
  return createPaymentRuntime(getWebRuntime().config, templateConfig.billing.providers, {
    appId: templateConfig.billing.appId,
    cache: getWebRuntime().cache,
    db,
  })
}
/**
 * 结账与回跳确认的付款方式未在 template.config 启用（如关闭中的 PayPal）时，在会话与空间查询之前
 * 直接返回与服务层相同的业务错误，不读库；服务层 createCheckout / confirmCheckout 仍保留同一检查。
 * 中间件在函数自身的校验之前运行，这里读到的是未校验的原始输入。
 */
export function disabledProviderResult(data: unknown) {
  const id = (data as { provider?: unknown } | null | undefined)?.provider
  if (typeof id !== 'string') return null
  if ((templateConfig.billing.providers as readonly string[]).includes(id)) return null
  return { ok: false as const, error: 'BILLING_PROVIDER_DISABLED' }
}
const withEnabledProvider = createMiddleware({ type: 'function' }).server(
  async ({ next, ...ctx }) => {
    const result = disabledProviderResult(ctx.data)
    // 返回带 result 的上下文即结束调用链，后续中间件与处理函数都不执行
    // 中间件类型只描述 next() 的结果，提前结束时的返回值与运行时约定一致，这里两支都按同一结果类型断言
    if (result) return { ...ctx, result } as never
    return (await next()) as never
  },
)
function runtime(db: Database) {
  try {
    return paymentRuntime(db)
  } catch (error) {
    if (error instanceof AppError && error.status === 503) setResponseStatus(503)
    throw error
  }
}
function service(db: Database) {
  return {
    db,
    providers: runtime(db).providers,
    enabledProviders: templateConfig.billing.providers,
  }
}
/** 支付回跳到发起请求的站点（决策 4）；`returnTo` 是 billing-return 之后要回到的本站页面 */
function siteOrigin() {
  return requestSiteOrigin(getRequest().url, templateConfig, getWebRuntime().config.APP_URL)
}
function returnUrl(slug: string, id: string, canceled = false, returnTo?: string) {
  const url = new URL(`/app/${encodeURIComponent(slug)}/billing-return`, siteOrigin())
  url.searchParams.set('provider', id)
  if (canceled) url.searchParams.set('canceled', 'true')
  if (returnTo) url.searchParams.set('returnTo', returnTo)
  // Stripe 把 {CHECKOUT_SESSION_ID} 换成本次结账编号，回跳页据此只查这一笔是否入账（花括号不能被编码）
  if (!canceled && id === 'stripe') return `${url.toString()}&providerRef={CHECKOUT_SESSION_ID}`
  return url.toString()
}
async function safe<T>(readOnly: boolean, action: () => Promise<T>) {
  try {
    if (readOnly) throw new AppError('WORKSPACE_READ_ONLY', 'Account is read-only', { status: 403 })
    return { ok: true as const, result: await action() }
  } catch (error) {
    if (error instanceof AppError && error.status === 503) setResponseStatus(503)
    // 非业务错误（服务商拒绝、网络等）对用户只显示 BILLING_UNAVAILABLE，原因需留在日志中排查。
    // 客户权限被拒（BILLING_CHECKOUT_UNAVAILABLE）已由 billing.stripe_customer_permission_denied 记下脱敏的步骤、
    // HTTP 状态与请求编号，这里不再记通用日志（不带异常消息和堆栈）
    if (
      (!(error instanceof AppError) || error.status >= 500) &&
      !(error instanceof AppError && error.code === 'BILLING_CHECKOUT_UNAVAILABLE')
    )
      log.error('billing.action_failed', { error })
    // 只有可恢复的拒付带回 PayPal 重新选择付款方式的链接（enable-paypal-checkout D2）
    const retryUrl =
      error instanceof AppError && error.code === 'BILLING_PAYMENT_DECLINED'
        ? error.details?.retryUrl
        : undefined
    if (typeof retryUrl === 'string')
      return { ok: false as const, error: 'BILLING_PAYMENT_DECLINED', retryUrl }
    return {
      ok: false as const,
      error: error instanceof AppError ? error.code : 'BILLING_UNAVAILABLE',
    }
  }
}
export const getPublicPricing = createServerFn({ method: 'GET' })
  .middleware([withBilling])
  .handler(() => {
    const db = getWebRuntime().db
    return customerCatalog(
      db,
      readinessOrClosed(() => paymentRuntime(db)),
    )
  })
export const getCustomerBilling = createServerFn({ method: 'GET' })
  .middleware([withBilling, withWorkspace])
  .inputValidator(workspace)
  .handler(async ({ context }) => ({
    ...(await customerBilling(
      context.db,
      context.workspace.id,
      context.member.role,
      templateConfig.billing.pastDueGraceDays,
    )),
    // 只读页面：支付未配置或配置无效时账单页照常显示，购买入口关闭
    catalog: await customerCatalog(
      context.db,
      readinessOrClosed(() => paymentRuntime(context.db)),
    ),
    dailyClaim:
      templateConfig.credits.enabled &&
      templateConfig.credits.dailyEnabled &&
      context.workspace.isPersonal &&
      context.workspace.id === context.user.id
        ? await getDailyCreditsClaim({ db: context.db, userId: context.user.id })
        : null,
    role: context.member.role,
    readOnly: context.workspaceReadOnly,
  }))
export const getCustomerUsage = createServerFn({ method: 'GET' })
  .middleware([withCredits, withWorkspace])
  .inputValidator(
    workspace.extend({
      ...creditPageSchema.shape,
      kind: z.enum(['ledger', 'batches']).default('ledger'),
    }),
  )
  .handler(({ context, data }) =>
    customerUsage(
      context.db,
      context.workspace.id,
      context.user.id,
      context.member.role,
      { limit: data.limit, offset: data.offset },
      data.kind,
    ),
  )
export const checkoutCustomer = createServerFn({ method: 'POST' })
  .middleware([withBilling, withEnabledProvider, withAccountUser, withWorkspace, withRealSession])
  .inputValidator(
    workspace.extend({
      accountUserId: z.string().min(1).optional(),
      provider,
      planPriceId: z.uuid(),
      idempotencyKey: z.uuid(),
      confirmSwitch: z.boolean().optional(),
      expectedOldSubscriptionId: z.uuid().optional(),
      returnTo: z.string().max(1024).optional(),
    }),
  )
  .handler(({ context, data }) =>
    safe(context.workspaceReadOnly, async () => {
      const returnTo = safeReturnPath(data.returnTo, templateConfig.i18n.locales)
      const result = await createCheckout(service(context.db), {
        ip: getWebRuntime().requestMeta.clientIp,
        provider: data.provider,
        planPriceId: data.planPriceId,
        idempotencyKey: data.idempotencyKey,
        ...(data.confirmSwitch === undefined ? {} : { confirmSwitch: data.confirmSwitch }),
        ...(data.expectedOldSubscriptionId
          ? { expectedOldSubscriptionId: data.expectedOldSubscriptionId }
          : {}),
        workspaceId: context.workspace.id,
        userId: context.user.id,
        successUrl: returnUrl(context.workspace.slug, data.provider, false, returnTo),
        cancelUrl: returnUrl(context.workspace.slug, data.provider, true, returnTo),
        presentation: checkoutPresentation(
          {
            requestUrl: getRequest().url,
            returnTo,
            currentLocale: getLocale(),
            credits: (count, locale) =>
              m.marketing_pricing_credits_pack({ count }, { locale: locale as Locale }),
          },
          templateConfig,
        ),
      })
      return { url: result.url }
    }),
  )
export const manageCustomerSubscription = createServerFn({ method: 'POST' })
  .middleware([withBilling, withAccountUser, withWorkspace, withRealSession])
  .inputValidator(
    workspace.extend({
      accountUserId: z.string().min(1).optional(),
      subscriptionId: z.uuid(),
      action: z.enum(['cancel', 'resume', 'portal', 'change']),
      planPriceId: z.uuid().optional(),
    }),
  )
  .handler(({ context, data }) =>
    safe(context.workspaceReadOnly, async () => {
      const ctx = service(context.db)
      const input = {
        ip: getWebRuntime().requestMeta.clientIp,
        subscriptionId: data.subscriptionId,
        workspaceId: context.workspace.id,
        userId: context.user.id,
      }
      if (data.action === 'portal')
        return {
          status: 'portal',
          url: await getPortalUrl(ctx, {
            ...input,
            returnUrl: new URL(
              `/app/${encodeURIComponent(context.workspace.slug)}/billing`,
              siteOrigin(),
            ).toString(),
          }),
        }
      if (data.action === 'change') {
        if (!data.planPriceId) throw new AppError('BILLING_PRICE_UNAVAILABLE', 'Choose a plan')
        return changePlan(ctx, { ...input, planPriceId: data.planPriceId })
      }
      if (data.action === 'cancel') await cancelSubscription(ctx, input)
      else await resumeSubscription(ctx, input)
      return { status: 'updated' }
    }),
  )
/** 付款回跳页查询这一笔是否已入账：只按本空间、平台与结账或订阅编号查，只返回是否到账；团队成员也能查 */
export const getCheckoutReceipt = createServerFn({ method: 'GET' })
  .middleware([withBilling, withWorkspace])
  .inputValidator(
    // Stripe 只收结账编号；PayPal 收订单（token）或订阅编号
    z.discriminatedUnion('provider', [
      workspace.extend({ provider: z.literal('stripe'), providerRef: z.string().min(1).max(255) }),
      workspace.extend({
        provider: z.literal('paypal'),
        providerRef: z.string().min(1).max(255).optional(),
        subscriptionId: z.string().min(1).max(255).optional(),
      }),
    ]),
  )
  .handler(async ({ context, data }) => ({
    received: await checkoutReceived(
      context.db,
      context.workspace.id,
      data.provider === 'stripe'
        ? { provider: 'stripe', providerRef: data.providerRef }
        : {
            provider: 'paypal',
            ...(data.providerRef ? { providerRef: data.providerRef } : {}),
            ...(data.subscriptionId ? { subscriptionId: data.subscriptionId } : {}),
          },
    ),
  }))
export const confirmCustomerCheckout = createServerFn({ method: 'POST' })
  .middleware([withBilling, withEnabledProvider, withAccountUser, withWorkspace, withRealSession])
  .inputValidator(
    workspace.extend({
      accountUserId: z.string().min(1).optional(),
      provider,
      providerRef: z.string().min(1).max(255),
    }),
  )
  .handler(({ context, data }) =>
    safe(context.workspaceReadOnly, async () => {
      await confirmCheckout(service(context.db), {
        provider: data.provider,
        providerRef: data.providerRef,
        workspaceId: context.workspace.id,
        userId: context.user.id,
      })
      return { status: 'awaiting_payment' }
    }),
  )
