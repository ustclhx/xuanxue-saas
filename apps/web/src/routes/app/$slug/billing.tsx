import {
  createFileRoute,
  notFound as featureNotFound,
  Link,
  useRouter,
} from '@tanstack/react-router'
import { enabledCurrency, formatMoney } from '@xuanxue/billing/currency'
import {
  Badge,
  Button,
  Checkbox,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from '@xuanxue/ui'
import { useEffect, useId, useRef, useState } from 'react'
import { trackEvent } from '../../../features/analytics/track.ts'
import { SpacePage } from '../../../features/app-shell/space-frame.tsx'
import { pageAccountId } from '../../../features/auth/page-account.ts'
import { sessionEndMessage } from '../../../features/auth/session-end.ts'
import { useMountedRef } from '../../../features/auth/use-mounted.ts'
import {
  entitlementPlanName,
  formatCredits,
  intervalSuffix,
  subscriptionRecordStatusLabel,
} from '../../../features/billing/billing-sections.tsx'
import {
  checkoutCustomer,
  getCustomerBilling,
  manageCustomerSubscription,
} from '../../../features/billing/customer.functions.ts'
import { billingDailyClaimState } from '../../../features/billing/daily-claim.ts'
import { planKey } from '../../../features/billing/plan-key.ts'
import { planDisplayName } from '../../../features/billing/plan-name.ts'
import { getCustomerRefunds } from '../../../features/billing/refund.functions.ts'
import { RefundSection } from '../../../features/billing/refund-section.tsx'
import { usePageLocale } from '../../../features/i18n/page-locale.ts'
import { displayPrices } from '../../../features/marketing/pricing-data.ts'
import { paypalUsdNotice } from '../../../features/readings/price.ts'
import { getReadingPricing } from '../../../features/readings/readings.functions.ts'
import { holdReloadDuring } from '../../../features/routing/chunk-reload.ts'
import { usePageRestored } from '../../../features/routing/page-restored.ts'
import { compactSearch, optionalEnum, optionalString } from '../../../features/routing/search.ts'
import { m } from '../../../paraglide/messages.js'
import { getLocale } from '../../../paraglide/runtime.js'
import { templateConfig } from '../../../server/template-config.ts'

export const Route = createFileRoute('/app/$slug/billing')({
  beforeLoad: () => {
    if (!templateConfig.billing.enabled) throw featureNotFound()
  },
  // 从公开页面发起购买时带上发起页面，支付后回到该页（决策 4；服务端再次校验）
  validateSearch: (search: Record<string, unknown>) =>
    compactSearch({
      returnTo: optionalString(search.returnTo, 1024),
      checkout: optionalEnum(search.checkout, ['success', 'canceled']),
      // 定价页「购买 / 订阅」带上套餐 key：积分包直接跳转支付页；订阅在没有续费中的订阅时直接结账，否则预选待确认
      buy: planKey(search.buy),
    }),
  loader: async ({ params }) => {
    const [billing, refunds, readings] = await Promise.all([
      getCustomerBilling({ data: { slug: params.slug } }),
      getCustomerRefunds({ data: { slug: params.slug } }),
      // 积分只用于详批：本站本语言没有已开放的详批时不出售积分包（与定价页同一判定）
      getReadingPricing({ data: { locale: getLocale() } })
        .then((pricing) => pricing.readings.length > 0)
        .catch(() => false),
    ])
    return { ...billing, refundView: refunds, readingsOpen: readings }
  },
  staleTime: 0,
  component: BillingPage,
})
// 按各行的币种格式化（TWD、KRW 无小数），不认识的币种不猜测单位
const money = (amount: number, currency: string) =>
  enabledCurrency(currency)
    ? formatMoney(amount, currency, getLocale())
    : m.billing_amount_unavailable()
const date = (value: Date | null) =>
  value ? new Date(value).toLocaleDateString('en-US', { timeZone: 'UTC' }) : m.billing_pending()
function BillingPage() {
  const page = Route.useLoaderData()
  const dailyClaim = billingDailyClaimState(page.dailyClaim)
  const { slug } = Route.useParams()
  const { returnTo, checkout: checkoutResult, buy } = Route.useSearch()
  const router = useRouter()
  const pageLocale = usePageLocale()
  const mounted = useMountedRef()
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  // PayPal 取消后回到本页时提示一次；成功回跳由下方付款记录体现
  const [message, setMessage] = useState(
    checkoutResult === 'canceled' ? m.billing_checkout_canceled() : '',
  )
  const planType = (planId: string) => page.catalog.plans.find((plan) => plan.id === planId)?.type
  const planName = (planId: string) => {
    const plan = page.catalog.plans.find((item) => item.id === planId)
    return plan ? planDisplayName(plan) : ''
  }
  type CatalogPrice = (typeof page.catalog.prices)[number]
  const isPack = (price: CatalogPrice) =>
    page.readingsOpen &&
    price.available &&
    price.interval === null &&
    planType(price.planId) === 'credit_pack'
  // 周期末取消仍是有效订阅：同一支付平台的新订阅/换档都沿用原币种。
  const currencySubscription = (providerId: string) =>
    page.subscriptions.find(
      (sub) =>
        sub.provider === providerId && ['active', 'trialing', 'past_due'].includes(sub.status),
    )
  const isPlan = (price: CatalogPrice) => {
    const existing = currencySubscription(price.provider)
    return (
      price.available &&
      planType(price.planId) === 'subscription' &&
      (!existing || price.currency.toUpperCase() === existing.currency.toUpperCase())
    )
  }
  // 支付方式「可选」要求已配置且有可购买的价格：只配置了密钥、价格全部停用（如临时关闭 Stripe 售卖）时
  // 不能默认选中它，否则页面只剩空白、定价页带来的购买也无法继续
  const sells = (providerId: string, planKey?: string) =>
    page.catalog.prices.some(
      (price) =>
        price.provider === providerId &&
        (isPack(price) || isPlan(price)) &&
        (!planKey || page.catalog.plans.find((plan) => plan.id === price.planId)?.key === planKey),
    )
  const selectable = page.catalog.providers.filter((p) => p.available && sells(p.id))
  const [provider, setProvider] = useState(
    // 定价页带 buy 进入时优先选能卖这个积分包的支付方式
    (buy ? selectable.find((p) => sells(p.id, buy)) : undefined)?.id ??
      selectable[0]?.id ??
      page.catalog.providers.find((p) => p.available)?.id ??
      page.catalog.providers[0]?.id ??
      '',
  )
  const providerId = useId()
  const planId = useId()
  const confirmId = useId()
  const [priceId, setPriceId] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const intent = useRef<{ key: string; uuid: string } | null>(null)
  const autoBuy = useRef(false)
  useEffect(() => setReady(true), [])
  useEffect(() => trackEvent('paywall_view'), [])
  const availableProviders = selectable.length
  const owner = page.role === 'owner'
  const disabled = !ready || busy || page.readOnly || !owner
  const renewing = page.subscriptions.find(
    (sub) =>
      !sub.cancelAtPeriodEnd && ['active', 'trialing', 'past_due', 'paused'].includes(sub.status),
  )
  // 积分包一次性购买、不涉及订阅替换：每个积分包一个按钮，点击即跳转支付页；订阅仍走选择 + 确认
  // 每个 (套餐, 周期) 只显示一行；积分包按语言选价，订阅优先沿用同平台旧订阅币种。
  const packPrices = displayPrices(page.catalog.prices.filter(isPack), getLocale(), provider)
  const existingSubscription = currencySubscription(provider)
  const planPrices = displayPrices(
    page.catalog.prices.filter(isPlan),
    getLocale(),
    provider,
    existingSubscription?.currency,
  )
  const selected = planPrices.find((price) => price.id === priceId)
  const currentProvider = page.catalog.providers.find((p) => p.id === provider)
  const providerLabel = (p: (typeof page.catalog.providers)[number]) =>
    selectable.includes(p) ? p.id : `${p.id} — ${m.billing_unavailable()}`
  const priceLabel = (price: (typeof planPrices)[number]) =>
    `${planName(price.planId)} · ${money(price.amount, price.currency)}${intervalSuffix(price.interval)}`
  const isSubscription =
    page.catalog.plans.find((plan) => plan.id === selected?.planId)?.type === 'subscription'
  const change = isSubscription && renewing?.provider === 'stripe' && provider === 'stripe'
  // 升级（积分更多）立即生效并按比例计费，新档积分从下个周期开始发放（design D8），确认前说明
  const planCredits = (priceId?: string) => {
    const planId = page.catalog.prices.find((price) => price.id === priceId)?.planId
    return page.catalog.plans.find((plan) => plan.id === planId)?.credits
  }
  const currentCredits = planCredits(renewing?.planPriceId)
  const upgrade =
    change && (currentCredits === undefined || (planCredits(selected?.id) ?? 0) > currentCredits)
  // 订阅只经 Stripe（design D3）：所选支付方式没有订阅价格、另一种有时说明订阅需用卡片付款
  const subscriptionsElsewhere =
    planPrices.length === 0 &&
    page.catalog.prices.some((price) => isPlan(price) && price.provider !== provider)
  const replacement = isSubscription && !change ? renewing : undefined
  const currentInterval = renewing?.interval
  // 月付与年付互换由服务端安排在当前周期结束时生效，确认前先说明生效时间
  const intervalChange =
    change &&
    Boolean(selected?.interval && currentInterval) &&
    selected?.interval !== currentInterval
  // 从付款页按返回键、页面从浏览器缓存原样回来：不再显示「正在跳转」
  usePageRestored(() => setMessage(''))
  async function manage(subscriptionId: string, action: 'cancel' | 'resume' | 'portal' | 'change') {
    setBusy(true)
    setMessage('')
    try {
      const accountUserId = pageAccountId()
      // 请求挂起期间不让脚本分块失效触发的自动刷新打断（即使已离开本页）
      const result = await holdReloadDuring(() =>
        manageCustomerSubscription({
          data: {
            slug,
            ...(accountUserId ? { accountUserId } : {}),
            subscriptionId,
            action,
            ...(action === 'change' ? { planPriceId: priceId } : {}),
          },
        }),
      )
      if (!mounted.current) return
      if (!result.ok) {
        setMessage(errorMessage(result.error))
        return
      }
      if ('url' in result.result && result.result.url) {
        window.location.assign(result.result.url)
        return
      }
      setMessage(
        result.result.status === 'scheduled'
          ? m.billing_change_scheduled()
          : m.billing_subscription_updated(),
      )
      await router.invalidate()
    } catch (error) {
      if (!mounted.current) return
      setMessage(sessionEndMessage(error, pageLocale) ?? m.billing_error_unknown())
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  async function checkout(target = selected) {
    if (target === selected && change && renewing && 'id' in renewing && renewing.id) {
      await manage(renewing.id, 'change')
      return
    }
    if (!target) return
    const switching = target === selected ? replacement : undefined
    const key = `${slug}:${provider}:${target.id}:${switching && 'id' in switching ? switching.id : ''}`
    if (intent.current?.key !== key) intent.current = { key, uuid: crypto.randomUUID() }
    setBusy(true)
    setMessage('')
    trackEvent('checkout_start', {
      plan: page.catalog.plans.find((plan) => plan.id === target.planId)?.key ?? '',
    })
    try {
      const idempotencyKey = intent.current.uuid
      const accountUserId = pageAccountId()
      // 请求挂起期间不让脚本分块失效触发的自动刷新打断（刷新会丢掉结账标识，重按会另建支付会话）
      const result = await holdReloadDuring(() =>
        checkoutCustomer({
          data: {
            slug,
            ...(accountUserId ? { accountUserId } : {}),
            provider: target.provider,
            planPriceId: target.id,
            idempotencyKey,
            ...(switching && 'id' in switching && switching.id
              ? { confirmSwitch: confirmed, expectedOldSubscriptionId: switching.id }
              : {}),
            ...(returnTo ? { returnTo } : {}),
          },
        }),
      )
      if (result.ok) {
        setMessage(m.billing_checkout_redirecting())
        window.location.assign(result.result.url)
        return
      }
      // 沿用的那一单已过期：换新标识再来一次；已付完：刷新本页显示到账结果，不再付一次
      if (result.error.startsWith('BILLING_CHECKOUT_')) intent.current = null
      if (result.error === 'BILLING_CHECKOUT_EXPIRED') return await checkout(target)
      if (result.error === 'BILLING_CHECKOUT_COMPLETED') return window.location.reload()
      setMessage(errorMessage(result.error))
    } catch (error) {
      if (!mounted.current) return
      setMessage(sessionEndMessage(error, pageLocale) ?? m.billing_checkout_error())
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  // 从定价页带 `buy` 进入：去掉参数（返回本页时不再触发），可购买时直接结账
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在首次可交互时处理一次
  useEffect(() => {
    if (!ready || !buy || autoBuy.current) return
    autoBuy.current = true
    const url = new URL(window.location.href)
    url.searchParams.delete('buy')
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
    const plan = page.catalog.plans.find((item) => item.key === buy)
    if (plan?.type === 'subscription') {
      const price = planPrices.find((item) => item.planId === plan.id && item.available)
      if (!price || disabled) return
      // 已有续费或仍未终止的旧订阅时只预选，展示沿用的币种后由用户确认结账
      if (renewing || existingSubscription) setPriceId(price.id)
      else void checkout(price)
      return
    }
    const price = packPrices.find((item) => item.planId === plan?.id && item.available)
    if (price && !disabled) void checkout(price)
  }, [ready])
  return (
    <SpacePage title={m.app_billing()}>
      <p>
        {m.billing_current_plan({
          plan: entitlementPlanName(page.entitlements, page.catalog.plans),
        })}
      </p>
      {page.credits && (
        <>
          <p>
            {m.billing_credit_balance({
              available: page.credits.available,
              held: page.credits.held,
              debt: page.credits.debt,
            })}
          </p>
          {dailyClaim && (
            <p role="status" data-status={dailyClaim.status} className="text-muted-foreground">
              {dailyClaim.status === 'elsewhere' ? (
                m.daily_credits_claimed_elsewhere()
              ) : (
                <>
                  <Badge variant="dot">{m.billing_page_daily_claimed_title()}</Badge>{' '}
                  {m.billing_page_daily_claimed_desc({ count: formatCredits(dailyClaim.credits) })}
                </>
              )}
            </p>
          )}
        </>
      )}
      <Link to="/app/$slug/usage" params={{ slug }} className="underline">
        {m.billing_credit_usage_link()}
      </Link>
      {page.subscriptions.filter(
        (sub) =>
          sub.currentPeriodEnd &&
          new Date(sub.currentPeriodEnd) > new Date() &&
          ['active', 'trialing', 'canceled', 'expired', 'past_due'].includes(sub.status),
      ).length > 1 && <p>{m.billing_overlap_notice()}</p>}
      {page.subscriptions.map((sub) => (
        <section key={sub.id} className="grid gap-3 rounded-xl border border-line bg-surface p-6">
          <h2 className="font-semibold">{planDisplayName({ key: sub.planKey, name: sub.name })}</h2>
          <p>
            {sub.provider} · {subscriptionRecordStatusLabel(sub.status)}
          </p>
          <p>
            {money(sub.amount, sub.currency)}
            {intervalSuffix(sub.interval)}
            {sub.priceActive ? '' : ` · ${m.billing_unavailable()}`}
          </p>
          <p>
            {sub.cancelAtPeriodEnd || ['canceled', 'expired', 'paused'].includes(sub.status)
              ? m.billing_paid_access_ends({ date: date(sub.currentPeriodEnd) })
              : m.billing_next_billing({ date: date(sub.currentPeriodEnd) })}
          </p>
          {sub.currentPeriodEnd && ['active', 'trialing', 'past_due'].includes(sub.status) && (
            <p data-testid="billing-sub-period-credits">
              {m.billing_sub_period_credits({ date: date(sub.currentPeriodEnd) })}
            </p>
          )}
          {owner && !sub.cancelAtPeriodEnd && sub.currentPeriodEnd && sub.status === 'active' && (
            <p data-testid="billing-sub-cancel-keeps">
              {m.billing_sub_cancel_keeps({ date: date(sub.currentPeriodEnd) })}
            </p>
          )}
          {owner && 'id' in sub && sub.id && (
            <div className="flex gap-3">
              <Button
                disabled={
                  disabled ||
                  !page.catalog.providers.some((p) => p.id === sub.provider && p.available)
                }
                onClick={() => void manage(sub.id, sub.cancelAtPeriodEnd ? 'resume' : 'cancel')}
              >
                {sub.cancelAtPeriodEnd
                  ? m.billing_resume_subscription()
                  : m.billing_cancel_at_period_end()}
              </Button>
              {sub.provider === 'stripe' && (
                <Button
                  disabled={
                    disabled ||
                    !page.catalog.providers.some((p) => p.id === 'stripe' && p.available)
                  }
                  onClick={() => void manage(sub.id, 'portal')}
                >
                  {m.billing_open_portal()}
                </Button>
              )}
            </div>
          )}
        </section>
      ))}
      {owner && (
        <section
          id="credit-packs"
          className="grid gap-3 rounded-xl border border-line bg-surface p-6"
        >
          <h2 id="subscriptions" className="font-semibold">
            {m.billing_choose_plan_or_pack()}
          </h2>
          {/* 只有一个可用支付方式时不显示选择器，直接用它结账（design D5） */}
          {availableProviders > 1 && (
            <div className="grid gap-2">
              <label htmlFor={providerId}>{m.billing_payment_method()}</label>
              <Select
                value={currentProvider ? provider : ''}
                disabled={disabled}
                onValueChange={(value) => {
                  setProvider(value)
                  setPriceId('')
                  setConfirmed(false)
                  intent.current = null
                }}
              >
                <SelectTrigger
                  id={providerId}
                  className="w-full"
                  placeholder={m.billing_payment_method()}
                  valueLabel={currentProvider ? providerLabel(currentProvider) : undefined}
                />
                <SelectContent>
                  {page.catalog.providers.map((p, index) => (
                    <SelectItem
                      key={p.id}
                      index={index}
                      value={p.id}
                      disabled={!selectable.includes(p)}
                    >
                      {providerLabel(p)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {!page.readingsOpen && (
            <p data-testid="billing-packs-not-open">{m.readings_packs_not_open()}</p>
          )}
          {subscriptionsElsewhere && (
            <p data-testid="billing-sub-stripe-only">{m.billing_sub_stripe_only()}</p>
          )}
          {paypalUsdNotice(getLocale(), provider) &&
            (packPrices.length > 0 || planPrices.length > 0) && (
              <p data-testid="billing-paypal-usd">{m.billing_paypal_usd_note()}</p>
            )}
          {packPrices.length > 0 && (
            <div className="flex flex-wrap gap-3">
              {packPrices.map((price) => (
                <Button
                  key={price.id}
                  disabled={disabled || !price.available}
                  onClick={() => void checkout(price)}
                >
                  {m.billing_buy_pack({
                    name: planName(price.planId),
                    amount: money(price.amount, price.currency),
                  })}
                </Button>
              ))}
            </div>
          )}
          {planPrices.length > 0 && (
            <div className="grid gap-2">
              <label htmlFor={planId}>{m.billing_plan()}</label>
              <Select
                value={selected ? priceId : ''}
                disabled={disabled}
                onValueChange={(value) => {
                  setPriceId(value)
                  setConfirmed(false)
                  intent.current = null
                }}
              >
                <SelectTrigger
                  id={planId}
                  className="w-full"
                  placeholder={m.billing_choose_plan()}
                  valueLabel={selected ? priceLabel(selected) : undefined}
                />
                <SelectContent>
                  {planPrices.map((price, index) => (
                    <SelectItem
                      key={price.id}
                      index={index}
                      value={price.id}
                      disabled={!price.available}
                    >
                      {priceLabel(price)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {/* 没有任何可购买的支付方式时说明原因，而不是留下空白（详批未开放另有说明） */}
          {selectable.length === 0 &&
            (page.readingsOpen || !page.catalog.providers.some((p) => p.available)) && (
              <p data-testid="billing-payments-unavailable">{m.billing_payments_unavailable()}</p>
            )}
          {replacement && (
            // Label 包住 Checkbox：整行（触屏上行高 44）都可点（模板 0.12.0，设计规范 §4 触控目标）；
            // 共享 Label 自带 leading-none，长确认文案在手机上折成多行时挤在一起，这里恢复正常行高
            <Label htmlFor={confirmId} className="items-start font-normal leading-normal">
              <Checkbox
                id={confirmId}
                disabled={disabled}
                checked={confirmed}
                onCheckedChange={(value) => setConfirmed(value === true)}
              />
              <span>
                {m.billing_switch_confirmation({ date: date(replacement.currentPeriodEnd) })}
              </span>
            </Label>
          )}
          {intervalChange && renewing && (
            <p>{m.billing_change_interval_notice({ date: date(renewing.currentPeriodEnd) })}</p>
          )}
          {upgrade && !intervalChange && (
            <p data-testid="billing-sub-upgrade">{m.billing_sub_upgrade_notice()}</p>
          )}
          {planPrices.length > 0 && (
            <p data-testid="billing-sub-autorenew">{m.billing_sub_autorenew()}</p>
          )}
          {planPrices.length > 0 && (
            <Button
              disabled={disabled || !selected?.available || Boolean(replacement && !confirmed)}
              onClick={() => void checkout()}
            >
              {change ? m.billing_change_plan() : m.billing_continue_checkout()}
            </Button>
          )}
        </section>
      )}
      {message && <p role="status">{message}</p>}
      <RefundSection
        slug={slug}
        page={page.refundView}
        readOnly={page.readOnly}
        pendingPayments={page.refunds.filter((r) => r.status === 'pending').map((r) => r.paymentId)}
      />
      {owner && (
        <section className="grid gap-3">
          <h2 className="font-semibold">{m.billing_payment_history()}</h2>
          <p>{m.billing_cancel_refund_notice()}</p>
          <table>
            <thead>
              <tr>
                <th>{m.billing_date()}</th>
                <th>{m.billing_provider()}</th>
                <th>{m.billing_amount()}</th>
                <th>{m.billing_status()}</th>
                <th>{m.billing_refunded()}</th>
              </tr>
            </thead>
            <tbody>
              {page.payments.map((payment) => (
                <tr key={payment.id}>
                  <td>{date(payment.paidAt)}</td>
                  <td>{payment.provider}</td>
                  <td>{money(payment.amount, payment.currency)}</td>
                  <td>{payment.status}</td>
                  <td>{money(payment.refundedAmount, payment.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {page.payments.length === 0 && <p>{m.billing_no_payments()}</p>}
          <h2 className="font-semibold">{m.billing_refund_requests()}</h2>
          {page.refunds.map((refund) => (
            <p key={refund.id}>
              {date(refund.createdAt)} · {refund.status}
            </p>
          ))}
          {page.refunds.length === 0 && <p>{m.billing_no_refund_requests()}</p>}
        </section>
      )}
    </SpacePage>
  )
}
function errorMessage(code: string) {
  if (code === 'BILLING_CURRENCY_CONFLICT') return m.billing_error_currency_conflict()
  // 支付平台拒绝了网站密钥的权限（例如缺 Customers 写）：配置问题，重试解决不了
  if (code === 'BILLING_CHECKOUT_UNAVAILABLE') return m.billing_error_checkout_unavailable()
  if (code === 'WORKSPACE_READ_ONLY') return m.billing_error_readonly()
  if (code === 'BILLING_OWNER_REQUIRED') return m.billing_error_owner()
  if (code === 'BILLING_PROVIDER_DISABLED' || code === 'BILLING_PRICE_UNAVAILABLE')
    return m.billing_error_unavailable()
  if (code === 'BILLING_SUBSCRIPTION_CHANGED' || code === 'BILLING_SWITCH_CONFIRMATION_REQUIRED')
    return m.billing_error_changed()
  return m.billing_error_unknown()
}
