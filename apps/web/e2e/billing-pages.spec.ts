import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { capture, grant, hold } from '@xuanxue/credits'
import { createDb } from '@xuanxue/db'
import { readLocalEnv } from '@xuanxue/db/worktree-env'
import { reply, requestData, serializer } from './billing-actions-helper.ts'
import { fixtureDb, hydrated, register, seedBillingCatalog, simulateClientIp } from './fixtures.ts'
import { stubTurnstile } from './turnstile.ts'

test('public pricing describes unavailable payments without a checkout success', async ({
  page,
}) => {
  await seedBillingCatalog()
  await page.goto('/pricing')
  await expect(page.getByRole('heading', { name: 'Pricing', exact: true })).toBeVisible()
  // 本地库通常未选定详批模型，说明暂不出售积分包；并行的 reading-unlock 用例开放数字命理详批时，
  // 价格仍未同步，显示「Online payment is coming soon」。两种情况都没有购买入口
  await expect(page.getByTestId('pricing-not-purchasable')).toContainText(
    /Full AI readings aren't open yet|Online payment is coming soon/,
  )
  const packs = page.getByTestId('pricing-pack')
  await expect(packs).toHaveCount(2)
  // 积分多的在前（设计稿 warm-refresh/PricingWestMobile.dc.html）；按本地化名称与积分数展示（pricing-page.tsx PACK_NAMES）
  await expect(packs.first()).toContainText('Value Pack')
  await expect(packs.first()).toContainText('150 credits')
  await expect(packs.last()).toContainText('Starter Pack')
  await expect(packs.last()).toContainText('$2.99')
  await expect(page.getByTestId('pricing-pack').getByRole('link')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /checkout|pay now/i })).toHaveCount(0)

  // 东方站语言版本
  await page.goto('/ko/pricing')
  await expect(page.getByRole('heading', { name: '요금 안내', exact: true })).toBeVisible()
  // 韩语按韩元结算并直接显示韩元价格（按界面语言结算币种，#147），不再是美元价格的约数
  await expect(page.getByTestId('pricing-pack').first()).toContainText('₩')
})

test('public pricing renders before hydration', async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    ...(baseURL ? { baseURL } : {}),
    javaScriptEnabled: false,
  })
  const page = await context.newPage()
  try {
    await page.goto('/pricing')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    // 项目修正：语言切换是页头 <details> 菜单加普通链接（多语言 SEO 规范 ML-08，不依赖水合）；
    // 西方站发布 es 后（#262）菜单出现，未水合时链接已在 HTML 里，指向本页的各语言版本
    await expect(page.getByRole('heading', { name: 'Pricing', exact: true })).toBeVisible()
    await expect(page.locator('header a[hreflang="en"]').first()).toHaveAttribute(
      'href',
      '/pricing',
    )
    await expect(page.locator('header a[hreflang="es"]').first()).toHaveAttribute(
      'href',
      '/es/pricing',
    )
  } finally {
    await context.close()
  }
})

test('billing and usage require a fresh authenticated workspace session', async ({ page }) => {
  await page.goto('/app/no-session/billing')
  await expect(page).toHaveURL(/\/login/)
  await page.goto('/app/no-session/usage')
  await expect(page).toHaveURL(/\/login/)
})

/** Server Function 路径段是 base64url 编码的 `{file, export}` */
function serverFnId(url: string): string {
  const segment = new URL(url).pathname.split('/').at(-1) ?? ''
  return Buffer.from(segment, 'base64url').toString('utf8')
}

const RETRY_URL = 'https://www.sandbox.paypal.com/checkoutnow?token=ORDER-TOKEN'

test('PayPal return captures once automatically and routes each result', async ({ page }) => {
  await simulateClientIp(page)
  await stubTurnstile(page)
  await register(page, `billing-return-${randomUUID()}@example.com`)
  const workspacePath = new URL(page.url()).pathname.replace(/\/$/, '')
  // 本地没有 PayPal 凭据：按与 A 组约定的契约模拟 confirmCustomerCheckout 的返回（design D2）
  const captures: Record<string, unknown>[] = []
  const results: unknown[] = []
  await page.route('**/_serverFn/**', async (route) => {
    const request = route.request()
    if (
      request.method() !== 'POST' ||
      !serverFnId(request.url()).includes('confirmCustomerCheckout')
    )
      return route.continue()
    captures.push(requestData(route))
    await reply(route, results.shift() ?? { ok: false, error: 'BILLING_UNAVAILABLE' })
  })
  await page.route('https://www.sandbox.paypal.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>PayPal sandbox</title>' }),
  )
  const confirmButton = page.getByRole('button', { name: 'Confirm payment' })
  // 项目修正：侧栏的每日积分提示也是 status（#144/#175），回跳提示只在主内容区内定位
  const notice = page.getByRole('main').getByRole('status')

  await test.step('subscription and canceled returns never capture', async () => {
    for (const [query, text] of [
      [
        'provider=paypal&subscription_id=I-SUBSCRIPTION&ba_token=BA-TOKEN&token=8F-TOKEN',
        'Your credits update after the payment is verified.',
      ],
    ] as const) {
      await page.goto(`${workspacePath}/billing-return?${query}`)
      await expect(notice).toContainText(text)
      await page.waitForLoadState('networkidle')
    }
    // 从账单页发起（无 returnTo）的取消直接回到账单页并提示
    await page.goto(
      `${workspacePath}/billing-return?provider=paypal&token=ORDER-TOKEN&canceled=true`,
    )
    await expect(page).toHaveURL(/\/billing\?checkout=canceled$/)
    await expect(notice).toContainText('Checkout was canceled.')
    await page.goto(
      `${workspacePath}/billing-return?provider=paypal&token=ORDER-TOKEN&canceled=true&returnTo=${encodeURIComponent('/ko/pricing')}`,
    )
    await expect(page).toHaveURL(/\/ko\/pricing\?checkout=canceled$/)
    expect(captures).toHaveLength(0)
  })

  await test.step('errors are localized from returnTo and can be retried', async () => {
    results.push(
      { ok: false, error: 'BILLING_UNAVAILABLE' },
      { ok: true, result: { status: 'awaiting_payment' } },
    )
    await page.goto(
      `${workspacePath}/billing-return?provider=paypal&token=ORDER-TOKEN&returnTo=${encodeURIComponent('/ko/pricing')}`,
    )
    // 「다시 시도」在水合后才可用（模板 0.12.0 同款：等水合后再断言与点击）
    await hydrated(page)
    await expect(page.getByRole('heading', { name: '결제', exact: true })).toBeVisible()
    await expect(notice).toContainText('결제를 확인하지 못했습니다')
    await expect(confirmButton).toHaveCount(0)
    expect(captures).toEqual([
      { slug: expect.any(String), provider: 'paypal', providerRef: 'ORDER-TOKEN' },
    ])
    await page.getByRole('button', { name: '다시 시도', exact: true }).click()
    await expect(page).toHaveURL(/\/ko\/pricing\?checkout=success$/)
    expect(captures).toHaveLength(2)
  })

  await test.step('success without returnTo goes to billing', async () => {
    captures.length = 0
    results.push({ ok: true, result: { status: 'awaiting_payment' } })
    await page.goto(`${workspacePath}/billing-return?provider=paypal&token=ORDER-TOKEN`)
    await expect(page).toHaveURL(new RegExp(`${workspacePath}/billing$`))
    expect(captures).toHaveLength(1)
  })

  await test.step('declined payment returns to PayPal', async () => {
    captures.length = 0
    results.push({ ok: false, error: 'BILLING_PAYMENT_DECLINED', retryUrl: RETRY_URL })
    await page.goto(`${workspacePath}/billing-return?provider=paypal&token=ORDER-TOKEN`)
    await expect(page).toHaveURL(RETRY_URL)
    expect(captures).toHaveLength(1)
  })
})

test('billing hides the payment method selector unless several providers are available', async ({
  page,
}) => {
  await seedBillingCatalog()
  await simulateClientIp(page)
  await stubTurnstile(page)
  await register(page, `billing-providers-${randomUUID()}@example.com`)
  let providers: { id: string; available: boolean }[] = []
  // 只改写客户端导航时账单 loader 的可用支付方式，其余请求照常
  await page.route('**/_serverFn/**', async (route) => {
    const request = route.request()
    if (request.method() !== 'GET' || !serverFnId(request.url()).includes('getCustomerBilling'))
      return route.continue()
    const response = await route.fetch()
    const envelope = serializer.fromCrossJSON(await response.json(), { refs: new Map() })
    const result = envelope.result as {
      catalog: {
        providers: unknown[]
        plans: { id: string; type: string }[]
        prices: Record<string, unknown>[]
      }
    }
    result.catalog.providers = providers
    // 项目修正：支付方式还须有可购买的价格才可选（#134），本地种子价格均未同步，
    // 为每个可用 Provider 补一条可售的月付订阅价格
    const subscription = result.catalog.plans.find((plan) => plan.type === 'subscription')
    if (!subscription) throw new Error('Billing catalog has no active subscription plan')
    result.catalog.prices = providers
      .filter((item) => item.available)
      .map((item) => ({
        id: randomUUID(),
        planId: subscription.id,
        provider: item.id,
        amount: 499,
        currency: 'usd',
        interval: 'month',
        active: true,
        available: true,
      }))
    await route.fulfill({
      status: response.status(),
      headers: { 'content-type': 'application/json', 'x-tss-serialized': 'true' },
      body: JSON.stringify(await serializer.toCrossJSONAsync(envelope, { refs: new Map() })),
    })
  })
  const workspacePath = new URL(page.url()).pathname.replace(/\/$/, '')
  const billingLink = page.locator('aside').getByRole('link', { name: 'Billing', exact: true })
  const heading = page.getByRole('heading', { name: 'Choose a plan or credit pack' })
  const selector = page.getByLabel(/Payment method/)
  for (const { name, list, visible } of [
    {
      name: 'single available provider',
      list: [
        { id: 'stripe', available: false },
        { id: 'paypal', available: true },
      ],
      visible: false,
    },
    {
      name: 'several available providers',
      list: [
        { id: 'stripe', available: true },
        { id: 'paypal', available: true },
      ],
      visible: true,
    },
  ]) {
    await test.step(name, async () => {
      providers = list
      await page.goto(`${workspacePath}/usage`)
      await page.waitForLoadState('networkidle')
      // 等待客户端导航真正经过被改写的 loader 请求（而不是整页 SSR）
      const loaded = page.waitForResponse((response) =>
        serverFnId(response.url()).includes('getCustomerBilling'),
      )
      await billingLink.click()
      await loaded
      await expect(heading).toBeVisible()
      await expect(selector).toHaveCount(visible ? 1 : 0)
    })
  }
})

test('ordinary members see their own ledger without workspace credits or billing history', async ({
  page,
}) => {
  const sql = fixtureDb()
  const email = `billing-member-${randomUUID()}@example.com`
  const workspaceId = randomUUID()
  const usageRef = randomUUID()
  const slug = `billing-${workspaceId}`
  try {
    await simulateClientIp(page)
    await stubTurnstile(page)
    await register(page, email)
    const [account] = await sql`select id from "user" where email=${email}`
    if (!account) throw new Error('Missing registered fixture')
    await sql`insert into organization (id,name,slug,site) values (${workspaceId},'Billing privacy fixture',${slug},'west')`
    await sql`insert into member (id,organization_id,user_id,role) values (${randomUUID()},${workspaceId},${account.id},'member')`
    const url = readLocalEnv('DATABASE_URL')
    if (!url) throw new Error('Missing isolated worktree database')
    const db = createDb({ connectionString: url })
    try {
      await grant(db, {
        workspaceId,
        source: 'admin',
        sourceRef: `workspace-private-reference:${workspaceId}`,
        amount: 100,
      })
      const reservation = await hold(db, {
        workspaceId,
        userId: String(account.id),
        amount: 2,
        refType: 'ai_message',
        refId: usageRef,
      })
      await capture(db, { workspaceId, holdId: reservation.id, actualAmount: 2 })
    } finally {
      await db.$client.end()
    }
    await page.goto(`/app/${slug}/usage`)
    await expect(page.getByText('Your own credit activity is shown below.')).toBeVisible()
    await expect(page.getByText(`ai_message · ${usageRef}`)).toBeVisible()
    expect(await page.content()).not.toContain('workspace-private-reference')
    await expect(page.getByRole('heading', { name: 'Credit batches' })).toHaveCount(0)
    await page.goto(`/app/${slug}/billing`)
    await expect(page.getByRole('heading', { name: 'Billing', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Payment history' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Continue to checkout' })).toHaveCount(0)
  } finally {
    await sql.end()
  }
})
