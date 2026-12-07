import { expect, test } from '@playwright/test'
import { message, register } from '../e2e/fixtures.ts'
import { liveDb } from './live-env.ts'
import { checkoutSessionId, payOnStripeCheckout } from './stripe-checkout.ts'

// tasks.md 10.1：从定价页进入，在 Stripe 托管结账页用官方测试卡付款，回跳应用后
// 由真实签名回调入账：付款 succeeded，且首付只发放一份订阅积分（本项目 Plus 每月 100）。
// 本地与 staging 共用（见 live-env.ts）；staging 上回调由 Stripe 直接投递到 workers.dev。
test('Stripe 测试卡订阅：从定价页结账、回跳与回调入账只发放一次积分', async ({ page }) => {
  const email = `stripe-live-${Date.now()}@example.com`
  await register(page, email)
  const slug = new URL(page.url()).pathname.split('/')[2] as string

  // 从公开定价页的原入口走到底：订阅卡的按钮带 buy 与回到定价页的 returnTo，经 /app 与账单页直接进托管结账页
  await page.goto('/pricing')
  const plus = page
    .getByTestId('pricing-sub')
    .filter({ has: page.getByRole('heading', { name: message('billing_plan_name_plus') }) })
  await expect(plus.getByTestId('pricing-sub-price')).toHaveText('$4.99')
  await expect(plus.getByText(message('pricing_per_month'), { exact: true })).toBeVisible()
  await plus.getByRole('link', { name: message('pricing_sub_cta'), exact: true }).click()
  await page.waitForURL(/checkout\.stripe\.com/, { timeout: 60_000 })
  expect(checkoutSessionId(page)).toMatch(/^cs_test_/)
  await payOnStripeCheckout(page, email)
  // 付款后回到发起购买的定价页（经 billing-return 重定向，带 checkout=success），不停在账单页
  await page.waitForURL(/\/pricing\?checkout=success$/, { timeout: 90_000 })

  const sql = liveDb()
  try {
    // 真实回调异步到达：轮询直到付款入账
    await expect
      .poll(
        async () => {
          const rows = await sql`select p.status, p.kind, p.amount from payment p
            join organization o on o.id = p.workspace_id where o.slug = ${slug}`
          return rows.map((r) => `${r.kind}:${r.status}:${r.amount}`)
        },
        { timeout: 90_000, intervals: [2000] },
      )
      .toEqual(['initial:succeeded:499'])
    const grants = await sql`select g.source, g.amount from credit_grant g
      join organization o on o.id = g.workspace_id where o.slug = ${slug} and g.source = 'subscription'`
    expect(grants.map((g) => `${g.source}:${g.amount}`)).toEqual(['subscription:100'])
    const [sub] = await sql`select s.status, s.provider from subscription s
      join organization o on o.id = s.workspace_id where o.slug = ${slug}`
    expect(sub).toMatchObject({ status: 'active', provider: 'stripe' })
  } finally {
    await sql.end()
  }
})
