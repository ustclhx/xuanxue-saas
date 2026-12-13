// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { formatMoney } from '@xuanxue/billing/currency'
import type { ComponentType, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { m } from '../../paraglide/messages.js'
import { baseLocale, locales, overwriteGetLocale } from '../../paraglide/runtime.js'
import { Route } from '../../routes/app/$slug/billing.tsx'
import { DailyCreditsNotice } from '../credits/daily-notice.tsx'
import { testLocale } from '../i18n/test-locales.ts'
import { checkoutCustomer, manageCustomerSubscription } from './customer.functions.ts'

const price = (
  id: string,
  planId: string,
  amount: number,
  available: boolean,
  provider = 'stripe',
) => ({
  id,
  planId,
  amount,
  currency: 'usd',
  provider,
  interval: planId === 'subscription' ? 'month' : null,
  available,
})
let readingsOpen = true
let search: { buy?: string } = {}
const subscriptionFixture = {
  id: 'sub',
  name: 'Existing Pro',
  planKey: 'pro',
  planPriceId: 'old',
  provider: 'stripe',
  amount: 399,
  currency: 'usd',
  interval: 'month',
  priceActive: false,
  status: 'active',
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
}
const page = {
  get readingsOpen() {
    return readingsOpen
  },
  role: 'owner',
  entitlements: { key: 'pro' },
  readOnly: false,
  credits: null as { available: number; held: number; debt: number } | null,
  dailyClaim: null as { credits: number; day: string; own: boolean } | null,
  subscriptions: [subscriptionFixture],
  payments: [],
  refunds: [],
  catalog: {
    providers: [{ id: 'stripe', available: true }],
    plans: [
      { id: 'pack', key: 'reading_single', name: 'Credits', type: 'credit_pack' },
      { id: 'subscription', key: 'pro', name: 'Pro', type: 'subscription' },
    ],
    prices: [
      price('pack-ready', 'pack', 199, true),
      price('pack-unavailable', 'pack', 99, false),
      price('subscription-ready', 'subscription', 699, true),
      price('old', 'subscription', 399, false),
    ],
  },
}
const original = {
  subscriptions: page.subscriptions,
  providers: page.catalog.providers,
  plans: page.catalog.plans,
  prices: page.catalog.prices,
}
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: object) => ({
    options,
    useLoaderData: () => page,
    useParams: () => ({ slug: 'personal' }),
    useSearch: () => search,
  }),
  notFound: vi.fn(),
  useRouter: () => ({}),
  Link: ({ children }: { children: ReactNode }) => <a href="/usage">{children}</a>,
}))
vi.mock('../app-shell/space-frame.tsx', () => ({
  SpacePage: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}))
vi.mock('./customer.functions.ts', () => ({
  checkoutCustomer: vi.fn(),
  manageCustomerSubscription: vi.fn(),
}))
vi.mock('../readings/readings.functions.ts', () => ({}))
vi.mock('./refund.functions.ts', () => ({}))
vi.mock('./refund-section.tsx', () => ({ RefundSection: () => null }))
vi.mock('../../server/template-config.ts', () => ({
  templateConfig: {
    billing: { enabled: true },
    features: { analytics: false },
    // 埋点模块（analytics/pvuv.ts）加载时按语言前缀生成排除规则
    i18n: { locales: ['en'] },
  },
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  page.subscriptions = original.subscriptions
  overwriteGetLocale(() => baseLocale)
  readingsOpen = true
  page.credits = null
  page.dailyClaim = null
  search = {}
  Object.assign(page.catalog, original)
})
const purchasesHtml = () => {
  const Component = Route.options.component as ComponentType
  const html = renderToStaticMarkup(<Component />)
  return html.slice(html.indexOf(m.billing_choose_plan_or_pack()))
}

it.each(locales)(
  'shows only purchasable options and keeps the old price in subscription information in %s',
  (locale) => {
    overwriteGetLocale(() => locale)
    const Component = Route.options.component as ComponentType
    const html = renderToStaticMarkup(<Component />)
    const purchases = html.slice(html.indexOf(m.billing_choose_plan_or_pack()))
    // 金额按界面语言格式化（es 按 es-419 输出「USD 1.99」，与拉美比索的「$」区分）
    const usd = (minor: number) => formatMoney(minor, 'USD', locale).replace(/\u00a0/g, ' ')
    expect(purchases.replace(/\u00a0/g, ' ')).toContain(usd(199))
    // 订阅价格在 @xuanxue/ui Select 中，选项列表展开后才渲染；SSR 只输出带占位文案的触发器
    expect(purchases).toContain(m.billing_choose_plan())
    expect(purchases.replace(/\u00a0/g, ' ')).not.toContain(usd(99))
    expect(purchases.replace(/\u00a0/g, ' ')).not.toContain(usd(399))
    expect(html.replace(/\u00a0/g, ' ')).toContain(
      // 周期后缀按界面语言（「/ 月」「/ mes」…），不再直接输出英文 month
      `${usd(399)} ${m.marketing_pricing_per_month()} · ${m.billing_unavailable()}`,
    )
    expect(html).toContain(m.billing_next_billing({ date: m.billing_pending() }))
    expect(html).toContain(m.billing_credit_usage_link())
  },
)

it('英文订阅记录卡保持原样：「stripe · active」「/ month」，已取消与已过期分开显示', () => {
  overwriteGetLocale(() => 'en')
  page.subscriptions = [
    subscriptionFixture,
    { ...subscriptionFixture, id: 'yearly', interval: 'year', status: 'canceled' },
    { ...subscriptionFixture, id: 'old', status: 'expired' },
  ]
  const Component = Route.options.component as ComponentType
  const html = renderToStaticMarkup(<Component />).replace(/\u00a0/g, ' ')
  expect(html).toContain('stripe · active')
  expect(html).toContain('stripe · canceled')
  expect(html).toContain('stripe · expired')
  expect(html).toContain(`${formatMoney(399, 'USD', 'en')} / month`)
  expect(html).toContain(`${formatMoney(399, 'USD', 'en')} / year`)
})

it('其他语言的订阅记录卡状态与周期用本语言，已取消与已过期仍分开', () => {
  overwriteGetLocale(() => testLocale('zh-Hans'))
  page.subscriptions = [
    { ...subscriptionFixture, interval: 'year', status: 'canceled' },
    { ...subscriptionFixture, id: 'old', status: 'expired' },
  ]
  const Component = Route.options.component as ComponentType
  const html = renderToStaticMarkup(<Component />)
  expect(html).toContain('stripe · 已取消')
  expect(html).toContain('stripe · 已过期')
  expect(html).toContain('/ 年')
  expect(html).not.toContain('/ year')
})

it.each(locales)('详批未开放时不出售积分包并说明原因（%s）', (locale) => {
  overwriteGetLocale(() => locale)
  readingsOpen = false
  const Component = Route.options.component as ComponentType
  const html = renderToStaticMarkup(<Component />)
  const purchases = html.slice(html.indexOf(m.billing_choose_plan_or_pack()))
  expect(purchases).toContain('data-testid="billing-packs-not-open"')
  expect(purchases).not.toContain('$1.99')
  // 订阅不受影响（价格在 Select 选项中，SSR 只渲染触发器）
  expect(purchases).toContain(m.billing_choose_plan())
})

it('已配置但价格全部停用的支付方式不作默认，改用有积分包的支付方式', () => {
  // 临时关闭 Stripe 售卖：Stripe 仍已配置，但没有可购买的价格
  page.catalog.providers = [
    { id: 'stripe', available: true },
    { id: 'paypal', available: true },
  ]
  page.catalog.plans = [
    ...original.plans,
    { id: 'five', key: 'reading_five', name: 'Five', type: 'credit_pack' },
  ]
  page.catalog.prices = [
    price('stripe-off', 'pack', 199, false),
    price('paypal-pack', 'pack', 199, true, 'paypal'),
    price('paypal-five', 'five', 699, true, 'paypal'),
  ]
  search = { buy: 'reading_single' }
  const purchases = purchasesHtml()
  // 只剩一个可选支付方式：不显示选择器，直接列出 PayPal 积分包
  expect(purchases).not.toContain('<select')
  expect(purchases).toContain('$1.99')
  expect(purchases).toContain('$6.99')
  expect(purchases).not.toContain('data-testid="billing-payments-unavailable"')
})

it('两种支付方式都可购买时保持选择器，按 buy 选中能卖该积分包的支付方式', () => {
  page.catalog.providers = [
    { id: 'stripe', available: true },
    { id: 'paypal', available: true },
  ]
  page.catalog.plans = [
    ...original.plans,
    { id: 'five', key: 'reading_five', name: 'Five', type: 'credit_pack' },
  ]
  page.catalog.prices = [
    price('stripe-five', 'five', 699, true),
    price('paypal-pack', 'pack', 199, true, 'paypal'),
  ]
  search = { buy: 'reading_single' }
  const purchases = purchasesHtml()
  expect(purchases).toContain('<select')
  // $1.99 只有 PayPal 在卖、$6.99 只有 Stripe 在卖：据此判断默认选中了 PayPal
  expect(purchases).toContain('$1.99')
  expect(purchases).not.toContain('$6.99')
})

it('已配置的支付方式都没有可购买价格时给出说明而不是空白', () => {
  page.catalog.providers = [{ id: 'stripe', available: true }]
  page.catalog.prices = [price('stripe-off', 'pack', 199, false)]
  expect(purchasesHtml()).toContain('data-testid="billing-payments-unavailable"')
})

it('繁体按新台币显示 Stripe 积分包；韩语选择 PayPal 时提示以美元结算', () => {
  overwriteGetLocale(() => testLocale('zh-Hant'))
  page.catalog.prices = [
    price('pack-usd', 'pack', 199, true),
    { ...price('pack-twd', 'pack', 6500, true), currency: 'TWD' },
  ]
  let purchases = purchasesHtml()
  expect(purchases).toContain('NT$65')
  expect(purchases).not.toContain('$1.99')
  expect(purchases).not.toContain('billing-paypal-usd')
  overwriteGetLocale(() => testLocale('ko'))
  page.catalog.providers = [{ id: 'paypal', available: true }]
  page.catalog.prices = [price('paypal-pack', 'pack', 199, true, 'paypal')]
  purchases = purchasesHtml()
  expect(purchases).toContain('US$1.99')
  expect(purchases).toContain('data-testid="billing-paypal-usd"')
})

it('订阅只经 Stripe：选 PayPal 时没有订阅选项并说明，积分包仍可用两种方式购买', () => {
  page.catalog.providers = [
    { id: 'stripe', available: true },
    { id: 'paypal', available: true },
  ]
  page.catalog.prices = [
    price('subscription-ready', 'subscription', 699, true),
    price('paypal-pack', 'pack', 199, true, 'paypal'),
  ]
  // 只有 PayPal 卖这个积分包：按 buy 默认选中 PayPal
  search = { buy: 'reading_single' }
  let purchases = purchasesHtml()
  expect(purchases).toContain('$1.99')
  expect(purchases).not.toContain(m.billing_continue_checkout())
  expect(purchases).toContain('data-testid="billing-sub-stripe-only"')
  expect(purchases).not.toContain('billing-sub-autorenew')
  // 默认（Stripe）：订阅选择与「每月自动续费，可随时取消」在结账按钮附近
  search = {}
  page.catalog.prices = [
    price('subscription-ready', 'subscription', 699, true),
    price('stripe-pack', 'pack', 199, true),
    price('paypal-pack', 'pack', 199, true, 'paypal'),
  ]
  purchases = purchasesHtml()
  expect(purchases).toContain(m.billing_continue_checkout())
  expect(purchases).toContain('data-testid="billing-sub-autorenew"')
  expect(purchases).not.toContain('billing-sub-stripe-only')
})

it.each(locales)('订阅分区的升级、到期、取消保留与自动续费文案齐全（%s）', (locale) => {
  overwriteGetLocale(() => locale)
  for (const text of [
    m.billing_sub_autorenew(),
    m.billing_sub_upgrade_notice(),
    m.billing_sub_period_credits({ date: '2026-12-01' }),
    m.billing_sub_cancel_keeps({ date: '2026-12-01' }),
    m.billing_sub_stripe_only(),
  ])
    expect(text).not.toMatch(/^billing_/)
  const Component = Route.options.component as ComponentType
  const html = renderToStaticMarkup(<Component />)
  // 现有订阅为 active：显示本期积分到期（日期待定时为「待定」）
  expect(html).not.toContain('billing-sub-period-credits')
})

it.each([
  ['zh-Hans', 'TWD', 'NT$325', 'US$1.99'],
  ['zh-Hant', 'USD', 'US$9.99', 'NT$65'],
] as const)(
  '换语言后仍展示现有订阅币种的换档价，积分包按语言（%s）',
  (locale, currency, expected, pack) => {
    overwriteGetLocale(() => testLocale(locale))
    page.subscriptions = [{ ...subscriptionFixture, currency }]
    page.catalog.prices = [
      price('pack-usd', 'pack', 199, true),
      { ...price('pack-twd', 'pack', 6500, true), currency: 'TWD' },
      price('plan-usd', 'subscription', 999, true),
      { ...price('plan-twd', 'subscription', 32500, true), currency: 'TWD' },
    ]
    search = { buy: 'pro' }
    const Component = Route.options.component as ComponentType
    render(<Component />)
    expect(screen.getByRole('combobox', { name: m.billing_plan() }).textContent).toContain(expected)
    expect(
      // 积分包按 key 显示当前语言的名称，不显示数据库名称
      screen.getByRole('button', {
        name: m.billing_buy_pack({ name: m.pricing_pack_single(), amount: pack }),
      }),
    ).toBeTruthy()
    expect(checkoutCustomer).not.toHaveBeenCalled()
  },
)

it('周期末取消后从定价页重订先展示旧币种价格，等待确认再结账', () => {
  overwriteGetLocale(() => testLocale('zh-Hans'))
  page.subscriptions = [{ ...subscriptionFixture, currency: 'TWD', cancelAtPeriodEnd: true }]
  page.catalog.prices = [
    price('plan-usd', 'subscription', 999, true),
    { ...price('plan-twd', 'subscription', 32500, true), currency: 'TWD' },
  ]
  search = { buy: 'pro' }
  const Component = Route.options.component as ComponentType
  render(<Component />)
  expect(checkoutCustomer).not.toHaveBeenCalled()
  expect(screen.getByRole('combobox', { name: m.billing_plan() }).textContent).toContain('NT$325')
  expect(
    screen.getByRole('button', { name: m.billing_continue_checkout() }).hasAttribute('disabled'),
  ).toBe(false)
})

it('换档遇到 Stripe 币种冲突时给出可操作提示', async () => {
  overwriteGetLocale(() => 'en')
  search = { buy: 'pro' }
  vi.mocked(manageCustomerSubscription).mockResolvedValue({
    ok: false,
    error: 'BILLING_CURRENCY_CONFLICT',
  })
  const Component = Route.options.component as ComponentType
  render(<Component />)
  fireEvent.click(screen.getByRole('button', { name: m.billing_change_plan() }))
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toBe(
      'Your subscription uses a different currency. Reload billing to use its currency, or contact support if checkout still fails.',
    ),
  )
})

it('同币种目标价不可售时不回退 USD', () => {
  page.subscriptions = [{ ...subscriptionFixture, currency: 'TWD' }]
  page.catalog.prices = [
    price('plan-usd', 'subscription', 999, true),
    { ...price('plan-twd', 'subscription', 32500, false), currency: 'TWD' },
  ]
  expect(purchasesHtml()).not.toContain('role="combobox"')
  expect(purchasesHtml()).toContain('data-testid="billing-payments-unavailable"')
})

it('旧订阅已终止后可按当前语言购买新订阅', () => {
  overwriteGetLocale(() => testLocale('zh-Hant'))
  page.subscriptions = [{ ...subscriptionFixture, status: 'canceled', currency: 'USD' }]
  page.catalog.prices = [{ ...price('plan-twd', 'subscription', 32500, true), currency: 'TWD' }]
  expect(purchasesHtml()).toContain('role="combobox"')
})

it.each(locales)('币种冲突提示已本地化（%s）', (locale) => {
  overwriteGetLocale(() => locale)
  expect(m.billing_error_currency_conflict()).not.toMatch(/^billing_/)
  if (locale !== 'en')
    expect(m.billing_error_currency_conflict()).not.toContain('Your subscription')
})

// 余额为零不代表当天未领：账单页只读取领取事实，不读取布局的 KV 检查状态。
it.each(locales)('每日积分耗尽后仍显示今日已领及领取数量（%s）', (locale) => {
  overwriteGetLocale(() => locale)
  page.credits = { available: 0, held: 0, debt: 0 }
  page.dailyClaim = { credits: 10, day: '2026-11-16', own: true }
  const Component = Route.options.component as ComponentType
  const html = renderToStaticMarkup(<Component />)
  expect(html).toContain('data-status="claimed"')
  expect(html).toContain(renderToStaticMarkup(m.billing_page_daily_claimed_title()))
  expect(html).toContain(m.billing_page_daily_claimed_desc({ count: '10' }))
  expect(html).not.toContain(m.billing_page_daily_claimed_desc({ count: '0' }))
})

// 同一邮箱的其他账户（另一站或别名）领走了今天的积分：本账户是 0，说明原因而不是写「今日已领 N」
it.each(locales)('今天的每日积分被同一邮箱的其他账户领走时说明原因（%s）', (locale) => {
  overwriteGetLocale(() => locale)
  page.credits = { available: 0, held: 0, debt: 0 }
  page.dailyClaim = { credits: 5, day: '2026-12-04', own: false }
  const Component = Route.options.component as ComponentType
  const html = renderToStaticMarkup(<Component />)
  expect(html).toContain('data-status="elsewhere"')
  expect(html).toContain(renderToStaticMarkup(m.daily_credits_claimed_elsewhere()))
  expect(html).not.toContain(m.billing_page_daily_claimed_desc({ count: '5' }))
})

// 布局的每日积分提示在账单页让位给余额旁的说明：整页只出现一次（审查 r1）
it('账单页的每日积分原因只出现一次（布局提示不重复）', () => {
  page.credits = { available: 0, held: 0, debt: 0 }
  page.dailyClaim = { credits: 5, day: '2026-12-04', own: false }
  const Component = Route.options.component as ComponentType
  const html = renderToStaticMarkup(
    <>
      <DailyCreditsNotice
        result={{ status: 'claimed_elsewhere' }}
        pathname="/ko/app/personal/billing"
      />
      <Component />
    </>,
  )
  const text = renderToStaticMarkup(m.daily_credits_claimed_elsewhere())
  expect(html.split(text).length - 1).toBe(1)
})

it('当天没有领取记录时不显示今日已领', () => {
  page.credits = { available: 10, held: 0, debt: 0 }
  const Component = Route.options.component as ComponentType
  expect(renderToStaticMarkup(<Component />)).not.toContain('data-status="claimed"')
})
