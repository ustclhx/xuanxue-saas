import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { capture, grant, hold } from '@xuanxue/credits'
import { createDb } from '@xuanxue/db'
import { readLocalEnv } from '@xuanxue/db/worktree-env'
import templateConfig from '../../../template.config.ts'
import { reply, requestData, serializer } from './billing-actions-helper.ts'
import {
  fixtureDb,
  hydrated,
  message,
  register,
  seedBillingCatalog,
  simulateClientIp,
} from './fixtures.ts'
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
  // 积分多的在前（设计稿 warm-refresh/PricingWestMobile.dc.html）；按本地化名称与积分数展示（billing/plan-name.ts）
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
  // 注册加五次回跳（订阅、两次取消、韩语失败与重试、成功、拒付），每次回跳都要等整页水合后才自动确认。
  // CI 开发服务器上 2026-12-05 跑到拒付一步已用 29.4 秒，本地复跑整条约 45 秒，超过默认 30 秒；按约 2 倍给 90 秒
  test.setTimeout(90_000)
  await simulateClientIp(page)
  await stubTurnstile(page)
  const email = `billing-return-${randomUUID()}@example.com`
  await register(page, email)
  const sql = fixtureDb()
  let accountUserId: string
  try {
    const [account] = await sql<{ id: string }[]>`select id from "user" where email = ${email}`
    if (!account) throw new Error('Missing registered billing-return account')
    accountUserId = account.id
  } finally {
    await sql.end()
  }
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
      // 从账单页发起的订阅回跳按订阅编号查到账（模板 #671，v0.16.0 同步），先显示「正在确认」
      [
        'provider=paypal&subscription_id=I-SUBSCRIPTION&ba_token=BA-TOKEN&token=8F-TOKEN',
        message('billing_return_checking'),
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
    // 账单页的退款区在本地无支付凭据时也有一条状态提示（模板 #666），按文案取取消提示
    await expect(notice.filter({ hasText: message('billing_checkout_canceled') })).toBeVisible()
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
    // 自动确认在水合后才发出：先等确认请求到达，再断言失败提示；「다시 시도」也在水合后才可用
    await expect.poll(() => captures.length, { timeout: 30_000 }).toBe(1)
    await hydrated(page)
    await expect(page.getByRole('heading', { name: '결제', exact: true })).toBeVisible()
    await expect(notice).toContainText('결제를 확인하지 못했습니다')
    await expect(confirmButton).toHaveCount(0)
    expect(captures).toEqual([
      {
        slug: expect.any(String),
        accountUserId,
        provider: 'paypal',
        providerRef: 'ORDER-TOKEN',
      },
    ])
    await page.getByRole('button', { name: '다시 시도', exact: true }).click()
    await expect(page).toHaveURL(/\/ko\/pricing\?checkout=success$/)
    expect(captures).toHaveLength(2)
    expect(captures[1]).toEqual({
      slug: expect.any(String),
      accountUserId,
      provider: 'paypal',
      providerRef: 'ORDER-TOKEN',
    })
  })

  await test.step('success without returnTo goes to billing', async () => {
    captures.length = 0
    results.push({ ok: true, result: { status: 'awaiting_payment' } })
    await page.goto(`${workspacePath}/billing-return?provider=paypal&token=ORDER-TOKEN`)
    // 自动确认在水合后才发出（design D1），CI 开发服务器上水合可能超过断言默认的 5 秒：
    // 先等确认请求发出，再断言跳转
    await expect.poll(() => captures.length, { timeout: 30_000 }).toBe(1)
    await expect(page).toHaveURL(new RegExp(`${workspacePath}/billing$`))
    expect(captures).toHaveLength(1)
  })

  await test.step('declined payment returns to PayPal', async () => {
    captures.length = 0
    results.push({ ok: false, error: 'BILLING_PAYMENT_DECLINED', retryUrl: RETRY_URL })
    await page.goto(`${workspacePath}/billing-return?provider=paypal&token=ORDER-TOKEN`)
    await expect.poll(() => captures.length, { timeout: 30_000 }).toBe(1)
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
    await expect(page.getByText(message('billing_usage_own_activity'))).toBeVisible()
    // 流水的说明列按用途显示，不显示内部引用编号
    await expect(
      page.getByRole('cell', { name: message('billing_usage_ref_ai_message'), exact: true }),
    ).toBeVisible()
    expect(await page.content()).not.toContain(usageRef)
    expect(await page.content()).not.toContain('workspace-private-reference')
    await expect(page.getByRole('heading', { name: message('billing_usage_batches') })).toHaveCount(
      0,
    )
    await page.goto(`/app/${slug}/billing`)
    await expect(page.getByRole('heading', { name: 'Billing', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Payment history' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Continue to checkout' })).toHaveCount(0)
  } finally {
    await sql.end()
  }
})

test('用量页两张表在 390px 下于盒内横向滚动，页面本身不横向滚动', async ({ page }) => {
  const sql = fixtureDb()
  try {
    await simulateClientIp(page)
    await stubTurnstile(page)
    await register(page, `usage-overflow-${randomUUID()}@example.com`)
    const slug = new URL(page.url()).pathname.split('/')[2] ?? ''
    const [workspace] = await sql`select id from organization where slug=${slug}`
    if (!workspace) throw new Error('Missing registered workspace')
    const [account] = await sql`select user_id from member where organization_id=${workspace.id}`
    if (!account) throw new Error('Missing workspace owner')
    const url = readLocalEnv('DATABASE_URL')
    if (!url) throw new Error('Missing isolated worktree database')
    const db = createDb({ connectionString: url })
    try {
      // 带 UUID 引用与批次 ID 的流水，自然宽度超过 390px 的内容区
      await grant(db, {
        workspaceId: String(workspace.id),
        source: 'admin',
        sourceRef: `usage-overflow:${randomUUID()}`,
        amount: 100,
        expiresAt: new Date(Date.UTC(2030, 0, 1)),
      })
      const reservation = await hold(db, {
        workspaceId: String(workspace.id),
        userId: String(account.user_id),
        amount: 2,
        refType: 'ai_message',
        refId: randomUUID(),
      })
      await capture(db, {
        workspaceId: String(workspace.id),
        holdId: reservation.id,
        actualAmount: 2,
      })
    } finally {
      await db.$client.end()
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/app/${slug}/usage`)
    // 标题层级不跳级：页面 h1 之下两个分节标题是 h2
    await expect(
      page.getByRole('heading', { level: 2, name: message('billing_usage_batches') }),
    ).toBeVisible()
    await expect(
      page.getByRole('heading', { level: 2, name: message('billing_usage_ledger') }),
    ).toBeVisible()
    // 项目：页面框架外层另有 main（含空间侧栏的 h2），层级只看正文区（最内层 main）
    const levels = await page
      .locator('main')
      .last()
      .locator('h1:visible, h2:visible, h3:visible, h4:visible, h5:visible, h6:visible')
      .evaluateAll((els) => els.map((el) => Number(el.tagName.slice(1))))
    expect(levels[0]).toBe(1)
    for (const [i, level] of levels.entries())
      if (i > 0) expect(level).toBeLessThanOrEqual((levels[i - 1] ?? 0) + 1)
    const tables = page.getByRole('table')
    await expect(tables).toHaveCount(2)
    const boxes = await tables.evaluateAll((els) =>
      els.map((el) => {
        const parent = el.parentElement as HTMLElement
        return {
          overflowX: getComputedStyle(parent).overflowX,
          scrollWidth: parent.scrollWidth,
          clientWidth: parent.clientWidth,
        }
      }),
    )
    // 两张表的外层都是横向滚动盒；流水表比盒子宽，溢出留在盒内
    expect(boxes.map((box) => box.overflowX)).toEqual(['auto', 'auto'])
    const ledger = boxes[1]
    expect(ledger?.scrollWidth).toBeGreaterThan(ledger?.clientWidth ?? Number.POSITIVE_INFINITY)
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(0)
    // 单元格有内边距（列文字不粘连），Credits 列右对齐
    const ledgerTable = tables.nth(1)
    const credits = ledgerTable.getByRole('cell', { name: '-2', exact: true })
    await expect(credits).toHaveCSS('text-align', 'right')
    await expect(credits).toHaveCSS('padding-left', '12px')
    await expect(ledgerTable.getByRole('columnheader', { name: 'Credits' })).toHaveCSS(
      'text-align',
      'right',
    )
    // 1280 侧边栏布局下流水表不再盒内横向滚动；顶部布局内容区更窄，仍在盒内滚动
    if (templateConfig.ui.appLayout === 'sidebar') {
      await page.setViewportSize({ width: 1280, height: 900 })
      await expect
        .poll(() =>
          ledgerTable.evaluate((el) => {
            const box = el.parentElement as HTMLElement
            return box.scrollWidth - box.clientWidth
          }),
        )
        .toBeLessThanOrEqual(0)
    }
  } finally {
    await sql.end()
  }
})

test('用量页枚举值、日期与空间标签页标题跟随账号语言', async ({ page }) => {
  // 项目：中文用已启用的 zh-Hans（项目没有 zh）；标签页标题带站点名（本地按西方站）
  const sql = fixtureDb()
  try {
    await simulateClientIp(page)
    await stubTurnstile(page)
    await register(page, `usage-i18n-${randomUUID()}@example.com`)
    const slug = new URL(page.url()).pathname.split('/')[2] ?? ''
    const [workspace] = await sql`select id from organization where slug=${slug}`
    if (!workspace) throw new Error('Missing registered workspace')
    const [account] = await sql`select user_id from member where organization_id=${workspace.id}`
    if (!account) throw new Error('Missing workspace owner')
    const url = readLocalEnv('DATABASE_URL')
    if (!url) throw new Error('Missing isolated worktree database')
    const db = createDb({ connectionString: url })
    try {
      await grant(db, {
        workspaceId: String(workspace.id),
        source: 'admin',
        sourceRef: `usage-i18n:${randomUUID()}`,
        amount: 100,
        expiresAt: new Date(Date.UTC(2030, 0, 1)),
      })
      const reservation = await hold(db, {
        workspaceId: String(workspace.id),
        userId: String(account.user_id),
        amount: 2,
        refType: 'ai_message',
        refId: randomUUID(),
      })
      await capture(db, {
        workspaceId: String(workspace.id),
        holdId: reservation.id,
        actualAmount: 2,
      })
    } finally {
      await db.$client.end()
    }
    const cases = [
      {
        locale: 'en',
        title: `${message('app_document_title', 'en').replace('{name}', message('workspace_personal_name', 'en'))} | Arcanumber`,
        plan: 'Current plan: Free',
        batch: [message('usage_page_source_admin', 'en'), 'Active', 'Jan 1, 2030'],
        ledger: [message('usage_page_type_grant', 'en'), 'Usage'],
        // 日期按语言、固定 UTC，到分钟
        date: /^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s[AP]M$/,
      },
      {
        locale: 'zh-Hans',
        // 本地 localhost 不是登记的站点，按语言取站名
        title: `${message('app_document_title', 'zh-Hans').replace('{name}', message('workspace_personal_name', 'zh-Hans'))}｜干支日`,
        // 套餐名与默认个人账户名按语言显示，数据库里仍是英文
        plan: '当前套餐：免费',
        batch: ['管理员发放', '生效中', '2030年1月1日'],
        ledger: ['发放', '消耗'],
        date: /^\d{4}年\d{1,2}月\d{1,2}日 \d{2}:\d{2}$/,
      },
    ]
    for (const { locale, title, plan, batch, ledger, date } of cases) {
      await test.step(locale, async () => {
        // 应用区按账号语言渲染（每次请求读会话中的 user.locale）
        await sql`update "user" set locale=${locale} where id=${account.user_id}`
        await page.goto(`/app/${slug}/usage`)
        await expect(page.locator('html')).toHaveAttribute('lang', locale)
        await expect(page).toHaveTitle(title)
        const [batches, ledgerTable] = [
          page.getByRole('table').nth(0),
          page.getByRole('table').nth(1),
        ]
        for (const text of batch)
          await expect(batches.getByRole('cell', { name: text, exact: true })).toBeVisible()
        for (const text of ledger)
          await expect(ledgerTable.getByRole('cell', { name: text, exact: true })).toBeVisible()
        const dates = await ledgerTable.locator('tbody tr td:first-child').allTextContents()
        expect(dates.length).toBeGreaterThan(0)
        for (const text of dates) expect(text).toMatch(date)
        await page.goto(`/app/${slug}/billing`)
        await expect(page.getByRole('main').getByText(plan, { exact: true })).toBeVisible()
      })
    }
  } finally {
    await sql.end()
  }
})

test('用量页超过一页的积分批次：首屏和翻页都不出现批次编号', async ({ page }) => {
  const sql = fixtureDb()
  try {
    await simulateClientIp(page)
    await stubTurnstile(page)
    await register(page, `usage-pages-${randomUUID()}@example.com`)
    const slug = new URL(page.url()).pathname.split('/')[2] ?? ''
    const [workspace] = await sql`select id from organization where slug=${slug}`
    if (!workspace) throw new Error('Missing registered workspace')
    const url = readLocalEnv('DATABASE_URL')
    if (!url) throw new Error('Missing isolated worktree database')
    const db = createDb({ connectionString: url })
    const ids: string[] = []
    try {
      // 26 批：第一页 25 批，第二页 1 批（按创建时间倒序，同一时间再按编号倒序）
      for (let n = 1; n <= 26; n++) {
        const batch = await grant(db, {
          workspaceId: String(workspace.id),
          source: 'admin',
          sourceRef: `usage-pages:${randomUUID()}`,
          amount: n,
          expiresAt: new Date(Date.UTC(2030, 0, 1)),
        })
        ids.push(batch.id)
      }
    } finally {
      await db.$client.end()
    }
    const response = await page.goto(`/app/${slug}/usage`)
    const html = (await response?.text()) ?? ''
    for (const id of ids) expect(html).not.toContain(id)
    const batches = page.getByRole('table').nth(0)
    await expect(batches.locator('tbody tr')).toHaveCount(25)
    const nextBatches = page.waitForResponse((r) => r.url().includes('_serverFn'))
    await page.getByRole('button', { name: 'Older batches' }).click()
    const body = await (await nextBatches).text()
    for (const id of ids) expect(body).not.toContain(id)
    // 第二页是剩下的批次（本例只预置了 26 批，注册本身不发积分）
    await expect(batches.locator('tbody tr')).toHaveCount(1)
    await expect(batches.getByRole('cell', { name: '1', exact: true }).first()).toBeVisible()
  } finally {
    await sql.end()
  }
})
