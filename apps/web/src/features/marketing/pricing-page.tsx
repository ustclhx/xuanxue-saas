import { Link } from '@tanstack/react-router'
import { moneyFormatLocale } from '@xuanxue/billing/currency'
import { cn } from '@xuanxue/ui'
import { PageWidth } from '@xuanxue/ui/project'
import { useEffect } from 'react'
import { m } from '../../paraglide/messages.js'
import { getLocale, localizeHref } from '../../paraglide/runtime.js'
import { templateConfig } from '../../server/template-config.ts'
import { trackEvent } from '../analytics/track.ts'
import { siteAccountNames } from '../auth/site-account-names.ts'
import { planDisplayName } from '../billing/plan-name.ts'
import { GrowthForm } from '../growth/forms.tsx'
import { AppAreaLink } from '../i18n/app-area-link.tsx'
import { primaryButton, secondaryButton, textLink } from '../readings/buttons.ts'
import { displayPrice, type PriceDisplay } from '../readings/price.ts'
import type { ReadingPricing } from '../readings/readings.functions.ts'
import { readingTitle } from '../readings/title.ts'
import { Bone } from '../shared/bone.tsx'
import { useSiteId } from '../site/context.tsx'
import { safeReturnPath } from '../site/return-path.ts'
import { siteOfLocale } from '../site/site.ts'
import { AiDisclaimer } from '../tools/disclaimer.tsx'
import { MarketingShell } from './marketing-shell.tsx'
import { DEFAULT_READING_CREDITS } from './pricing-credits.ts'
import { displayProvider, type PublicPricingCatalog, selectDisplayPrice } from './pricing-data.ts'
import type { LivePricingStatus } from './pricing-live.ts'

const CURRENCY_NAMES: Record<string, () => string> = {
  USD: m.pricing_currency_usd,
  TWD: m.pricing_currency_twd,
  KRW: m.pricing_currency_krw,
  JPY: m.pricing_currency_jpy,
}

type CatalogPlan = PublicPricingCatalog['plans'][number]

interface Offer {
  readonly key: string
  readonly name: string
  readonly credits: number
  readonly creditExpiryDays: number | null
  /** 结算币种的最小单位 */
  readonly amount: number | null
  readonly currency: string
  /** 有价格已同步到支付商且付款方式可用 */
  readonly available: boolean
}

/**
 * 订阅只在有订阅价格的平台上展示（enable-subscriptions-daily-credits D3，PayPal 不卖订阅）：
 * 按 template.config 顺序取第一个可用且有该套餐价格的平台，都不可用时取第一个有价格的平台。
 */
function subscriptionProvider(
  catalog: PublicPricingCatalog,
  prices: readonly { provider: string }[],
) {
  const priced = (id: string) => prices.some((price) => price.provider === id)
  return (
    catalog.providers.find((p) => p.available && priced(p.id))?.id ??
    catalog.providers.find((p) => priced(p.id))?.id ??
    prices[0]?.provider
  )
}

function offer(catalog: PublicPricingCatalog, plan: CatalogPlan, locale: string): Offer {
  const subscription = plan.type === 'subscription'
  // 只有月付（D1）：订阅取 month 价格，积分包取一次性价格
  const prices = catalog.prices.filter(
    (price) => price.planId === plan.id && price.interval === (subscription ? 'month' : null),
  )
  const provider = subscription ? subscriptionProvider(catalog, prices) : displayProvider(catalog)
  const price = provider ? selectDisplayPrice(prices, locale, provider) : undefined
  return {
    key: plan.key,
    name: planDisplayName(plan),
    credits: plan.credits,
    creditExpiryDays: plan.creditExpiryDays,
    amount: price?.amount ?? null,
    currency: price?.currency ?? 'USD',
    available: prices.some((item) => item.available),
  }
}

/**
 * 积分包价格按界面语言在主展示平台上选价（与结账同一规则，localize-checkout-currency D5）：
 * zh-Hant 为 TWD、ko 为 KRW，本地价格不可购买时回退 USD。
 */
/** 订阅每月积分与可解锁份数；份数按语言的单复数规则选文案（英文、西班牙文 1 份用单数） */
function subCreditsLine(credits: number, count: number, upTo: boolean, locale: string) {
  const one = new Intl.PluralRules(locale).select(count) === 'one'
  const line = upTo
    ? one
      ? m.pricing_sub_credits_up_to_one
      : m.pricing_sub_credits_up_to
    : one
      ? m.pricing_sub_credits_one
      : m.pricing_sub_credits
  return line({ credits: String(credits), count: String(count) })
}

export function creditPacks(catalog: PublicPricingCatalog, locale: string): Offer[] {
  return catalog.plans
    .filter((plan) => plan.type === 'credit_pack' && plan.credits > 0)
    .map((plan) => offer(catalog, plan, locale))
    .sort((a, b) => a.credits - b.credits)
}

/** 在售订阅档位（不含免费档与没有月付价格的模板示例），按积分从少到多 */
export function subscriptionPlans(catalog: PublicPricingCatalog, locale: string): Offer[] {
  return catalog.plans
    .filter(
      (plan) =>
        plan.type === 'subscription' &&
        plan.credits > 0 &&
        catalog.prices.some((price) => price.planId === plan.id && price.interval === 'month'),
    )
    .map((plan) => offer(catalog, plan, locale))
    .sort((a, b) => a.credits - b.credits)
}

/**
 * 积分包或订阅能否在本站购买：积分主要用于详批，本站本语言没有已开放的详批时（`readings` 为空，
 * 判定见 readings/availability.ts）暂停出售；否则需有可购买的价格。
 */
export function packPurchasable(pack: Pick<Offer, 'available'>, readingsOpen: boolean): boolean {
  return readingsOpen && pack.available
}

const money = (item: Offer, locale: string): PriceDisplay | null =>
  item.amount === null
    ? null
    : displayPrice({ amount: item.amount, currency: item.currency }, locale)

/** 免费档价格：与订阅同币种的 0 元，不显示小数 */
function zeroPrice(currency: string, locale: string): string {
  const code = currency.toUpperCase()
  return new Intl.NumberFormat(moneyFormatLocale(code, locale), {
    style: 'currency',
    currency: code,
    maximumFractionDigits: 0,
  }).format(0)
}

type Faq = readonly [string, string]

// 设计稿 warm-refresh/Pricing{East,West}Mobile.dc.html：区块标题用 heading 角色，方案卡是 surface 上的对象，不画边框
const sectionTitle = 'm-0 font-heading text-ink text-subtitle'
const planCard = 'flex flex-col gap-3 rounded-object bg-surface p-6 sm:p-8'
const planName = 'm-0 font-heading text-ink text-subtitle'
const planList = 'm-0 flex list-none flex-col gap-1 p-0 text-body text-ink-muted'
const badge =
  'inline-flex min-h-6 shrink-0 items-center rounded-full bg-surface-2 px-2.5 text-caption text-ink-muted'

/**
 * 定价页（launch-v1-production 1.3，enable-subscriptions-daily-credits 4.1；版式见设计稿
 * warm-refresh/Pricing{East,West}Mobile.dc.html，refresh-visual-system-warm 8.1）：
 * 单次购买积分包、免费档、每月方案、积分扣用顺序、本语言可解锁的详批与常见问题。
 * 详批尚未开放时说明暂不出售；订阅价格不可购买时显示「即将开放」、积分包不显示购买入口。
 * 页面只依赖传入的目录与详批清单，预渲染不读数据库。
 * 目录未确认（冷缓存只有构建快照、详批开放数据缺失）时 `status` 不是 `ready`：价格与方案区先显示加载骨架，
 * 重读用尽仍未确认时显示加载失败和重试按钮，不展示快照里的示例金额，也不把未确认当作「暂不出售」。
 */
export function PricingPage({
  catalog,
  readings,
  status = 'ready',
  onRetry,
}: {
  catalog: PublicPricingCatalog
  readings: ReadingPricing['readings']
  status?: LivePricingStatus
  onRetry?: () => void
}) {
  const settled = status === 'ready'
  const locale = getLocale()
  // 购买后回到本站本语言的定价页（specs/multi-site「账号与付费跨站可用」）：经 /app 与账单页转交结账，付款或取消后回跳到这里
  const returnTo = safeReturnPath(localizeHref('/pricing', { locale }), templateConfig.i18n.locales)
  const buySearch = (key: string) => ({ buy: key, ...(returnTo ? { returnTo } : {}) })
  // 东方站根路径英文（5b）：同一语言在两站各有定价页，免费工具与品牌按站点
  const siteId = useSiteId()
  const eastEnglish = siteId === 'east' && locale === 'en'
  useEffect(() => trackEvent('paywall_view'), [])
  const packs = creditPacks(catalog, locale)
  const subs = subscriptionPlans(catalog, locale)
  const readingsOpen = readings.length > 0
  const anyPurchasable = [...packs, ...subs].some((item) => packPurchasable(item, readingsOpen))
  // 起步积分按实际开放的详批中最便宜的一项；没有开放详批时才用默认值
  const perReading = readings.length
    ? Math.min(...readings.map((r) => r.credits))
    : DEFAULT_READING_CREDITS
  // 开放的详批价格不一时只能说「起」「最多」，不能把最低价说成每份的固定价
  const mixedReadingCredits = readings.some((r) => r.credits !== perReading)
  const refundDays = String(templateConfig.billing.refundWindowDays)
  const daily = templateConfig.credits.enabled && templateConfig.credits.dailyEnabled
  // 「版本 B」新用户首次登录共 20 积分 = 注册赠送 + 当天每日领取（文案写死合计数，与每日数一样）
  const firstLogin = daily && templateConfig.billing.signupBonusCredits > 0
  const subCurrency = subs.find((sub) => sub.amount !== null)?.currency.toUpperCase() ?? 'USD'
  const subReference = subs.some((sub) => money(sub, locale)?.reference)
  const subFaq: Faq[] = subs.length
    ? [
        [m.pricing_faq_sub_rollover_q(), m.pricing_faq_sub_rollover_a()],
        [m.pricing_faq_sub_cancel_q(), m.pricing_faq_sub_cancel_a({ days: refundDays })],
      ]
    : []
  // 每日领取规则与同一邮箱两站共享额度（daily-credits spec）
  const dailyFaq: Faq[] = daily
    ? [
        [
          m.daily_credits_faq_q(),
          m.daily_credits_faq_a(
            siteAccountNames(
              eastEnglish ? 'east' : (siteOfLocale(locale, templateConfig) ?? 'west'),
              locale,
            ),
          ),
        ],
      ]
    : []
  const faq: Faq[] = [
    [
      m.pricing_faq_free_q(),
      // 共享英文文案写的是西方站「card meanings」；东方站英文没有牌义页，单独覆盖
      eastEnglish
        ? 'All BaZi, Zi Wei Dou Shu and tarot tools, with their standard results. No account is needed.'
        : m.pricing_faq_free_a(),
    ],
    ...subFaq,
    ...dailyFaq,
    [m.pricing_faq_fail_q(), m.pricing_faq_fail_a()],
    [m.pricing_faq_refund_q(), m.pricing_faq_refund_a({ days: refundDays })],
    [m.pricing_faq_accuracy_q(), m.pricing_faq_accuracy_a()],
    [m.pricing_faq_pay_q(), m.pricing_faq_pay_a()],
    [m.pricing_faq_currency_q(), m.pricing_faq_currency_a()],
  ]
  // 设计稿把「最划算」标在积分最多的积分包上，它也是页面上唯一的主按钮
  const bestPack = packs.length > 1 ? packs.at(-1) : undefined
  return (
    <MarketingShell>
      <PageWidth className="flex flex-col gap-12 pb-16 sm:pb-28">
        <header className="flex max-w-180 flex-col gap-2 pt-5 sm:gap-3 sm:pt-10">
          <h1 className="m-0 text-balance font-heading text-ink text-title">{m.pricing_h1()}</h1>
          {/* 补充句自带前导空格（en / ko），中文直接衔接 */}
          <p className="m-0 text-body text-ink-muted">
            {m.pricing_lead()}
            {firstLogin ? m.pricing_lead_first_login() : daily && m.pricing_lead_daily()}
          </p>
          {settled && !anyPurchasable && (
            <p
              role="status"
              data-testid="pricing-not-purchasable"
              className="m-0 mt-2 rounded-field bg-surface-2 px-4 py-3 text-body text-ink"
            >
              {readingsOpen ? m.pricing_payments_soon() : m.readings_packs_not_open()}
            </p>
          )}
        </header>

        {settled ? (
          <>
            <section aria-labelledby="pricing-packs" className="flex flex-col gap-4">
              <h2 id="pricing-packs" className={sectionTitle}>
                {subs.length > 0 ? m.pricing_packs_once_title() : m.pricing_packs_title()}
              </h2>
              <div className="grid gap-4 sm:grid-cols-2">
                {/* 积分多的在前（设计稿：超值包、入门包） */}
                {[...packs].reverse().map((pack) => {
                  const price = money(pack, locale)
                  const best = pack === bestPack
                  return (
                    <article key={pack.key} data-testid="pricing-pack" className={planCard}>
                      <div className="flex items-baseline justify-between gap-3">
                        <h3 className={planName}>{pack.name}</h3>
                        {best && <span className={badge}>{m.pricing_pack_best_value()}</span>}
                      </div>
                      {price && (
                        <p
                          className="m-0 font-heading text-ink text-title"
                          data-testid="pricing-pack-price"
                        >
                          {price.text}
                        </p>
                      )}
                      <ul className={planList}>
                        <li>{m.pricing_pack_credits({ credits: String(pack.credits) })}</li>
                      </ul>
                      {price?.reference && (
                        <p className="m-0 text-caption text-ink-subtle">
                          {m.billing_cny_reference({ price: price.reference })}
                        </p>
                      )}
                      {packPurchasable(pack, readingsOpen) && (
                        <AppAreaLink
                          to="/app"
                          search={buySearch(pack.key)}
                          className={cn(best ? primaryButton : secondaryButton, 'mt-auto w-full')}
                        >
                          {m.pricing_pack_buy()}
                        </AppAreaLink>
                      )}
                    </article>
                  )
                })}
              </div>
              <PayNote catalog={catalog} packs={packs} locale={locale} />
            </section>

            {subs.length > 0 && (
              <section aria-labelledby="pricing-free" className="flex flex-col gap-4">
                <h2 id="pricing-free" className={sectionTitle}>
                  {m.pricing_free_name()}
                </h2>
                <article data-testid="pricing-free" className={planCard}>
                  <p className="m-0 font-heading text-ink text-title">
                    {zeroPrice(subCurrency, locale)}
                  </p>
                  <ul className={planList}>
                    <li>
                      {eastEnglish
                        ? 'All BaZi, Zi Wei Dou Shu and tarot tools'
                        : m.pricing_free_tools()}
                    </li>
                    {firstLogin && <li>{m.pricing_free_first_login()}</li>}
                    {daily && <li>{m.pricing_free_daily()}</li>}
                    {daily && <li>{m.pricing_free_daily_expiry()}</li>}
                  </ul>
                  <Link
                    to="/register"
                    data-link-zone="action"
                    className={cn(textLink, 'gap-1 self-start')}
                  >
                    {m.pricing_free_cta()}
                    <span aria-hidden="true">→</span>
                  </Link>
                </article>
              </section>
            )}

            {subs.length > 0 && (
              <section aria-labelledby="pricing-subs" className="flex flex-col gap-4">
                <h2 id="pricing-subs" className={sectionTitle}>
                  {m.pricing_subs_title()}
                </h2>
                <div className="grid gap-4 sm:grid-cols-2">
                  {subs.map((sub) => {
                    const price = money(sub, locale)
                    return (
                      <article key={sub.key} data-testid="pricing-sub" className={planCard}>
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                          <h3 className={planName}>{sub.name}</h3>
                          <p className={cn(planName, 'flex items-baseline gap-x-1')}>
                            {price && <span data-testid="pricing-sub-price">{price.text}</span>}
                            <span>{m.pricing_per_month()}</span>
                          </p>
                        </div>
                        {price?.reference && (
                          <p className="m-0 text-caption text-ink-subtle">
                            {m.billing_cny_reference({ price: price.reference })}
                          </p>
                        )}
                        <ul className={planList}>
                          <li>
                            {subCreditsLine(
                              sub.credits,
                              Math.floor(sub.credits / perReading),
                              mixedReadingCredits,
                              locale,
                            )}
                          </li>
                          <li>{m.pricing_sub_usage()}</li>
                          <li>{m.pricing_sub_cancel()}</li>
                        </ul>
                        {packPurchasable(sub, readingsOpen) ? (
                          <AppAreaLink
                            to="/app"
                            search={buySearch(sub.key)}
                            className={cn(secondaryButton, 'mt-auto w-full')}
                          >
                            {m.pricing_sub_cta()}
                          </AppAreaLink>
                        ) : (
                          <span
                            data-testid="pricing-sub-soon"
                            className="mt-auto inline-flex min-h-12 items-center justify-center rounded-full bg-surface-2 px-7 text-body text-ink-muted"
                          >
                            {m.pricing_sub_soon()}
                          </span>
                        )}
                      </article>
                    )
                  })}
                </div>
                <p
                  role="note"
                  className="m-0 max-w-180 text-caption text-ink-subtle"
                  data-testid="pricing-sub-note"
                >
                  {m.pricing_sub_note({ currency: CURRENCY_NAMES[subCurrency]?.() ?? subCurrency })}
                  {subReference && m.pricing_sub_reference_note()}
                </p>
              </section>
            )}

            {subs.length > 0 && (
              <section
                aria-labelledby="pricing-order"
                className="flex flex-col gap-1 rounded-object bg-surface-2 p-6 sm:px-8"
              >
                <h2 id="pricing-order" className={sectionTitle}>
                  {m.pricing_order_title()}
                </h2>
                <p className="m-0 max-w-180 text-body text-ink-muted">
                  {daily ? m.pricing_order_desc() : m.pricing_order_desc_no_daily()}
                </p>
              </section>
            )}

            {readings.length > 0 && (
              <section aria-labelledby="pricing-readings" className="flex flex-col gap-4">
                <h2 id="pricing-readings" className={sectionTitle}>
                  {m.pricing_unlock_title()}
                </h2>
                <ul className="m-0 grid list-none gap-x-6 p-0 text-body text-ink sm:grid-cols-2 [&>li]:border-line [&>li]:border-b [&>li]:py-2">
                  {readings.map((reading) => (
                    <li key={reading.kind}>{readingTitle(reading.kind)}</li>
                  ))}
                </ul>
                <p role="note" className="m-0 text-caption text-ink-subtle">
                  {(mixedReadingCredits ? m.pricing_unlock_note_from : m.pricing_unlock_note)({
                    credits: String(perReading),
                  })}
                </p>
              </section>
            )}
          </>
        ) : status === 'unavailable' ? (
          <section
            role="alert"
            data-testid="pricing-unavailable"
            className="flex flex-col items-start gap-3 rounded-object bg-surface-2 p-6 sm:px-8"
          >
            <p className="m-0 text-body text-ink">{m.pricing_load_failed()}</p>
            <button type="button" className={secondaryButton} onClick={onRetry}>
              {m.common_error_retry()}
            </button>
          </section>
        ) : (
          <PricingSkeleton />
        )}

        <section aria-labelledby="pricing-faq" className="flex max-w-180 flex-col gap-4">
          <h2 id="pricing-faq" className={sectionTitle}>
            {m.pricing_faq_title()}
          </h2>
          {/* 原生 details：无需脚本即可展开，答案始终在服务端输出的 HTML 中 */}
          <div className="border-line border-t">
            {faq.map(([question, answer], index) => (
              <details key={question} open={index === 0} className="group border-line border-b">
                <summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-4 py-3 font-medium text-body text-ink focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-3 [&::-webkit-details-marker]:hidden">
                  {question}
                  <svg
                    viewBox="0 0 20 20"
                    aria-hidden="true"
                    className="size-5 shrink-0 text-ink-subtle transition-transform group-open:rotate-180 motion-reduce:transition-none"
                  >
                    <path
                      d="M5 8l5 5 5-5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </summary>
                <p className="m-0 pb-5 text-body text-ink-muted">{answer}</p>
              </details>
            ))}
          </div>
          <p className="m-0 flex flex-wrap gap-x-6">
            <Link to="/refund" className={textLink}>
              {m.marketing_footer_refund()}
            </Link>
            <Link to="/terms" className={textLink}>
              {m.marketing_footer_terms()}
            </Link>
            <Link to="/disclaimer" className={textLink}>
              {m.marketing_footer_disclaimer()}
            </Link>
          </p>
          <AiDisclaimer />
        </section>
      </PageWidth>
      {templateConfig.features.newsletter ? <GrowthForm feature="newsletter" /> : null}
    </MarketingShell>
  )
}

/** 目录未确认时价格区的加载骨架，版式对应积分包两列卡片 */
function PricingSkeleton() {
  return (
    <div
      role="status"
      aria-label={m.pricing_loading()}
      data-testid="pricing-loading"
      className="flex flex-col gap-4"
    >
      <Bone className="h-7 w-48" />
      <div className="grid gap-4 sm:grid-cols-2">
        {[0, 1].map((key) => (
          <div key={key} className={planCard}>
            <Bone className="h-6 w-32" />
            <Bone className="h-9 w-28" />
            <Bone className="h-4 w-3/4" />
            <Bone className="mt-2 h-12 w-full rounded-full" />
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * 积分包的结算说明：卡片按界面语言的结算币种（与展示价格一致），PayPal 一律美元并列出美元价格；
 * 结算币种本就是美元时只说明两者均为美元（localize-checkout-currency 决策 2）。
 * PayPal 未在 template.config 启用时不提 PayPal，只说明积分有效期。
 */
function PayNote({
  catalog,
  packs,
  locale,
}: {
  catalog: PublicPricingCatalog
  packs: readonly Offer[]
  locale: string
}) {
  const days = Math.min(...packs.map((pack) => pack.creditExpiryDays ?? Number.POSITIVE_INFINITY))
  if (!Number.isFinite(days)) return null
  const currency = packs.find((pack) => pack.amount !== null)?.currency.toUpperCase() ?? 'USD'
  const paypalEnabled = catalog.providers.some((provider) => provider.id === 'paypal')
  const paypal = packs.flatMap((pack) => {
    const plan = catalog.plans.find((item) => item.key === pack.key)
    const price = catalog.prices.find(
      (item) =>
        item.planId === plan?.id &&
        item.provider === 'paypal' &&
        item.interval === null &&
        item.currency.toUpperCase() === 'USD',
    )
    return price ? [displayPrice(price, locale).text] : []
  })
  const text = !paypalEnabled
    ? m.pricing_pack_expiry({ days: String(days) })
    : currency === 'USD'
      ? m.pricing_pay_note_usd({ days: String(days) })
      : paypal.length
        ? m.pricing_pay_note_local({
            currency: CURRENCY_NAMES[currency]?.() ?? currency,
            prices: paypal.join(' / '),
            days: String(days),
          })
        : m.pricing_pack_expiry({ days: String(days) })
  return (
    <p
      role="note"
      className="m-0 max-w-180 text-caption text-ink-subtle"
      data-testid="pricing-pay-note"
    >
      {text}
    </p>
  )
}
