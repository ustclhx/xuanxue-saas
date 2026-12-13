import { describe, expect, it } from 'vitest'
import { examplePricingCatalog } from '../../../scripts/pricing-snapshot.ts'
import {
  groupPricingPlans,
  marketingPlans,
  pricingFeatures,
  pricingForInterval,
  selectDisplayPrice,
} from './pricing-data.ts'

describe('公开定价展示', () => {
  it('groups subscriptions and packs while changing only subscription intervals and retaining features', () => {
    const catalog = examplePricingCatalog()
    const groups = groupPricingPlans(marketingPlans(catalog))
    expect(groups.subscriptions.every((plan) => plan.type === 'subscription')).toBe(true)
    expect(groups.creditPacks.length).toBeGreaterThan(0)
    for (const plan of groups.subscriptions) {
      expect(pricingForInterval(plan, 'year').every((price) => price.interval === 'year')).toBe(
        true,
      )
      expect(plan.features).toEqual(catalog.plans.find((entry) => entry.key === plan.key)?.features)
      expect(pricingFeatures(plan.features)).toContainEqual({
        key: 'maxConcurrentTasks',
        value: plan.features.maxConcurrentTasks,
      })
    }
    for (const pack of groups.creditPacks)
      expect(pricingForInterval(pack, 'year')).toEqual(pricingForInterval(pack, 'month'))
  })

  it('仅有积分包的目录在两种订阅周期下仍返回全部一次性价格', () => {
    const catalog = examplePricingCatalog()
    const packPlans = catalog.plans.filter((plan) => plan.type === 'credit_pack')
    const groups = groupPricingPlans(marketingPlans({ ...catalog, plans: packPlans }))
    expect(groups.subscriptions).toEqual([])
    expect(groups.creditPacks.map((plan) => plan.key)).toEqual(packPlans.map((plan) => plan.key))
    expect(groups.creditPacks.length).toBeGreaterThan(0)
    for (const pack of groups.creditPacks) {
      const prices = pricingForInterval(pack, 'month')
      expect(prices.length).toBeGreaterThan(0)
      expect(prices.every((price) => price.interval === null)).toBe(true)
      expect(pricingForInterval(pack, 'year')).toEqual(prices)
    }
  })

  it('区块展示积分包的积分与价格，并合并不同支付渠道的同周期报价', () => {
    const plans = marketingPlans(examplePricingCatalog())
    const single = plans.find((plan) => plan.key === 'reading_single')
    expect(single).toMatchObject({ credits: 50 })
    // 不同支付渠道的同周期同币种报价合并为一项，价目表的每个结算币种各保留一项
    expect(single?.prices.map((p) => [p.interval, p.currency, p.amount])).toEqual([
      [null, 'USD', 299],
      [null, 'TWD', 9700],
      [null, 'KRW', 4200],
      [null, 'JPY', 450],
    ])
  })
})

describe('展示选价（localize-checkout-currency 5.1）', () => {
  const row = (provider: string, currency: string, available = true) => ({
    id: `${provider}-${currency}`,
    planId: 'pack',
    provider,
    interval: null,
    currency,
    available,
  })
  const prices = [
    row('stripe', 'USD'),
    row('stripe', 'TWD'),
    row('stripe', 'KRW'),
    row('paypal', 'USD'),
  ]

  it.each([
    ['zh-Hant', 'stripe', 'stripe-TWD'],
    ['ko', 'stripe', 'stripe-KRW'],
    ['zh-Hans', 'stripe', 'stripe-USD'],
    ['en', 'stripe', 'stripe-USD'],
    ['ko', 'paypal', 'paypal-USD'],
    ['zh-Hant', 'paypal', 'paypal-USD'],
  ])('%s + %s 展示 %s', (locale, provider, id) => {
    expect(selectDisplayPrice(prices, locale, provider)?.id).toBe(id)
  })

  it('本地价格缺失或不可购买时显示 USD', () => {
    expect(selectDisplayPrice([row('stripe', 'USD')], 'zh-Hant', 'stripe')?.id).toBe('stripe-USD')
    expect(
      selectDisplayPrice([row('stripe', 'USD'), row('stripe', 'KRW', false)], 'ko', 'stripe')?.id,
    ).toBe('stripe-USD')
  })

  it('支付尚未开通时按目标币种展示金额', () => {
    const closed = prices.map((price) => ({ ...price, available: false }))
    expect(selectDisplayPrice(closed, 'ko', 'stripe')?.id).toBe('stripe-KRW')
  })
})
