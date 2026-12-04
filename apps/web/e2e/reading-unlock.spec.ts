import { errors, expect, type Page, test } from '@playwright/test'
import { grant } from '@xuanxue/credits'
import { newId } from '@xuanxue/shared'
import { readShareFragment } from '../src/features/tools/share.ts'
import {
  actionDb,
  actor,
  completeOfflineCheckout,
  reply,
  requestData,
  serializer,
} from './billing-actions-helper.ts'
import { fillDate } from './date-field.ts'
import { emailLink, fixtureDb, PASSWORD, register } from './fixtures.ts'
import { chooseOption } from './select.ts'
import { signedInVisitor } from './session-fixture.ts'
import { stubTurnstile } from './turnstile.ts'

// add-reading-monetization tasks.md 3.1：新访客在结果页点击解锁 → 登录 → 积分不足时购买积分包
// （PayPal 离线模拟：拦截 Checkout 的 Server Function，在 capture 时模拟入账积分并走真实的 billing-return
// 回跳）→ 回到原结果页，输入从 `unlock` 令牌恢复，自动开始生成。
// 本地没有真实模型：POST /api/readings 被拦截并返回模拟的 UI message 流（生成管线由
// test/readings.test.ts 以 fake provider 覆盖），这里断言请求体是恢复后的原始输入。

// Life Path 计算器在 `/life-path-number`（openspec separate-landing-homepage design.md D1），不在首页
const TOOL = '/life-path-number'
const MODEL_KEY = `e2e-reading-${newId()}`
const PACK_PLAN = newId()
const PACK_PRICE = newId()

test.beforeAll(async () => {
  const sql = fixtureDb()
  try {
    await sql`insert into ai_model (id, key, kind, provider, provider_model_id, pricing)
      values (${newId()}, ${MODEL_KEY}, 'text', 'anthropic', 'mock-model', ${sql.json({ mode: 'token', inputPer1k: 1, outputPer1k: 1 })})`
    await sql`insert into plan (id, key, name, type, credits, features, sort, active)
      values (${PACK_PLAN}, ${`e2e-reading-pack-${PACK_PLAN}`}, 'E2E Reading', 'credit_pack', 50,
        '{}'::jsonb, 1000, false)`
    await sql`insert into plan_price (id, plan_id, provider, provider_price_id, interval, amount, currency, active)
      values (${PACK_PRICE}, ${PACK_PLAN}, 'paypal', ${`e2e:${PACK_PRICE}`}, null, 299, 'usd', false)`
  } finally {
    await sql.end()
  }
})

// offlinePayPal 拦截全部 _serverFn：用例结束时仍在途的报价请求会让 route.fetch 抛「Test ended」（同 billing-actions.spec），
// 结束前撤掉路由并忽略在途请求的错误
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test.afterAll(async () => {
  const sql = fixtureDb()
  try {
    await sql`delete from setting where key = 'readings.numerology-full.modelKey'`
    await sql`delete from plan_price where id = ${PACK_PRICE}`
    await sql`delete from plan where id = ${PACK_PLAN}`
    await sql`delete from ai_model where key = ${MODEL_KEY}`
  } finally {
    await sql.end()
  }
})

/**
 * 由管理员在后台选定详批模型：保存时清除设置缓存（KV 缓存 60 秒，直接写库可能读到旧值）。
 * 结束后清空 Cookie，后续步骤是未登录的新访客。
 */
async function enableReading(page: Page) {
  const email = `reading-admin-${newId()}@example.com`
  await register(page, email, 'Readings Admin')
  const sql = fixtureDb()
  try {
    await sql`update "user" set role = 'admin' where email = ${email}`
  } finally {
    await sql.end()
  }
  await page.goto('/admin/settings')
  const form = page.getByRole('form', { name: 'Paid readings' })
  // 模型选择已改为 @xuanxue/ui 的 Select（模板 0.3.0），不能用原生 selectOption
  await chooseOption(form.locator('#reading-model-numerology-full'), MODEL_KEY)
  await form.getByRole('button', { name: 'Save paid readings' }).click()
  await expect(form.getByRole('status')).toHaveText(/^Saved\./)
  await page.context().clearCookies()
}

const REPORT_STREAM = [
  { type: 'start', messageId: 'm1' },
  { type: 'text-start', id: 't1' },
  { type: 'text-delta', id: 't1', delta: '## Overview\n\nYour life path **11** ' },
  { type: 'text-delta', id: 't1', delta: 'is a master number.' },
  { type: 'text-end', id: 't1' },
  { type: 'finish' },
]
  .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
  .join('')

/** Server Function 路径段是 base64url 编码的 `{file, export}` */
function serverFnId(url: string): string {
  const segment = new URL(url).pathname.split('/').at(-1) ?? ''
  return Buffer.from(segment, 'base64url').toString('utf8')
}

/**
 * 离线 PayPal：报价中注入本测试的积分包（本地没有 PayPal 凭据，readiness 为不可用）；
 * Checkout 返回 billing-return 地址，自动 capture 时模拟入账。其余 Server Function 照常访问真实服务。
 */
async function offlinePayPal(page: Page, email: string, purchases: string[]) {
  await page.route('**/_serverFn/**', async (route) => {
    const request = route.request()
    if (request.method() === 'POST') {
      const data = requestData(route)
      if (data.providerRef && String(data.providerRef).startsWith('e2e-reading:')) {
        const owner = await actor(email)
        const db = actionDb()
        try {
          await grant(db, {
            workspaceId: owner.workspaceId,
            source: 'purchase',
            sourceRef: String(data.providerRef),
            amount: 50,
          })
        } finally {
          await db.$client.end()
        }
        return reply(route, { ok: true })
      }
      if (data.planPriceId !== PACK_PRICE) return route.continue()
      purchases.push(String(data.returnTo))
      const owner = await actor(email)
      const ref = `e2e-reading:${newId()}`
      const url = `/app/${owner.slug}/billing-return?provider=paypal&token=${ref}&returnTo=${encodeURIComponent(String(data.returnTo))}`
      return reply(route, { ok: true, result: { url } })
    }
    // 只改写解锁卡的报价；其余 GET 照常
    if (!serverFnId(request.url()).includes('getReadingOffer')) return route.continue()
    const response = await route.fetch()
    const body = await response.json()
    const envelope = serializer.fromCrossJSON(body, { refs: new Map() })
    const result = envelope.result as { packs?: unknown[]; available?: boolean } | undefined
    if (!result || !('packs' in result) || !result.available)
      return route.fulfill({ response, json: body })
    result.packs = [
      { planPriceId: PACK_PRICE, provider: 'paypal', credits: 50, amount: 299, currency: 'USD' },
    ]
    await route.fulfill({
      status: response.status(),
      headers: { 'content-type': 'application/json', 'x-tss-serialized': 'true' },
      body: JSON.stringify(await serializer.toCrossJSONAsync(envelope, { refs: new Map() })),
    })
  })
}

test('新访客登录并购买积分包后回到原结果页，自动开始生成', async ({ page }) => {
  // dev server 首次编译工具页分包较慢，默认 30 秒不够
  test.setTimeout(90_000)
  await stubTurnstile(page)
  await enableReading(page)
  const email = `unlock-${newId()}@example.com`
  await register(page, email, 'Unlock Visitor')
  await page.context().clearCookies()
  const purchases: string[] = []
  await offlinePayPal(page, email, purchases)
  const generated: unknown[] = []
  await page.route('**/api/readings', async (route) => {
    generated.push(route.request().postDataJSON())
    await route.fulfill({
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
        'x-reading-id': '01900000-0000-7000-8000-000000000001',
      },
      body: REPORT_STREAM,
    })
  })

  await page.goto(TOOL)
  await fillDate(page, 'Date of birth', '1987-11-29')
  await page.getByRole('button', { name: 'Calculate' }).first().click()
  const card = page.getByTestId('reading-unlock')
  // 每份详批 10 积分（2026-11-17「版本 A」），按 50 积分 $2.99 的积分包（2026-11-18「版本 B」）折算为 $0.60
  await expect(card.getByText('10 credits', { exact: true })).toBeVisible()
  await expect(card.getByTestId('reading-price')).toContainText('$0.60')
  await expect(card.getByRole('listitem').first()).toHaveText('Overview')
  await card.getByRole('button', { name: /^AI reading · \d+ credits$/ }).click()

  // 未登录：本语言登录页，redirect 带签名的 unlock 参数
  await expect(page).toHaveURL(/\/login\?redirect=%2Flife-path-number%3Funlock%3D/)
  const form = page.getByRole('form', { name: 'Sign in with password' })
  await form.getByLabel('Email', { exact: true }).fill(email)
  await form.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await form.getByRole('button', { name: 'Sign in', exact: true }).click()

  // 回到结果页（工具页，令牌的 returnTo 为发起时的路径）：输入恢复，积分不足 → 积分包
  await expect(page).toHaveURL(/\/life-path-number#r=/, { timeout: 30_000 })
  const pack = page.getByTestId('reading-pack')
  await expect(pack).toContainText('50 credits')
  expect(generated).toEqual([])
  await completeOfflineCheckout(page, () => pack.click())

  // 付款回跳：billing-return → 原页 ?unlock=…&checkout=success → 自动生成
  const stream = page.getByTestId('reading-stream')
  await expect(stream.getByRole('heading', { name: 'Overview' })).toBeVisible()
  await expect(stream.getByText('is a master number.')).toBeVisible()
  expect(purchases).toHaveLength(1)
  expect(purchases[0]).toMatch(/^\/life-path-number\?unlock=[\w\-.]+$/)
  expect(generated).toEqual([
    {
      kind: 'numerology-full',
      input: { year: 1987, month: 11, day: 29 },
      locale: 'en',
      site: 'west',
    },
  ])
  // 回跳参数已清理，刷新不会再次自动生成
  expect(new URL(page.url()).search).toBe('')
  await page.reload()
  await expect(page.getByTestId('reading-unlock')).toBeVisible()
  expect(generated).toHaveLength(1)
})

/**
 * 离线订阅（enable-subscriptions-daily-credits 4.3）：报价中注入一个 Stripe 月付档位；结账时模拟
 * invoice.paid 首期入账 100 积分，并像 Stripe Checkout 一样直接回到 `returnTo?checkout=success`。
 */
const PLAN_PRICE = newId()
async function offlineSubscription(page: Page, email: string, subscribed: string[]) {
  await page.route('**/_serverFn/**', async (route) => {
    const request = route.request()
    if (request.method() === 'POST') {
      const data = requestData(route)
      if (data.planPriceId !== PLAN_PRICE) return route.continue()
      subscribed.push(String(data.provider))
      const owner = await actor(email)
      const db = actionDb()
      try {
        await grant(db, {
          workspaceId: owner.workspaceId,
          source: 'purchase',
          sourceRef: `e2e-subscription:${newId()}`,
          amount: 100,
        })
      } finally {
        await db.$client.end()
      }
      return reply(route, {
        ok: true,
        result: { url: `${String(data.returnTo)}&checkout=success` },
      })
    }
    if (!serverFnId(request.url()).includes('getReadingOffer')) return route.continue()
    const response = await route.fetch()
    const body = await response.json()
    const envelope = serializer.fromCrossJSON(body, { refs: new Map() })
    const result = envelope.result as { packs?: unknown[]; plans?: unknown[]; available?: boolean }
    if (!result || !('packs' in result) || !result.available)
      return route.fulfill({ response, json: body })
    result.packs = [
      { planPriceId: PACK_PRICE, provider: 'stripe', credits: 50, amount: 299, currency: 'USD' },
    ]
    result.plans = [
      {
        key: 'plus',
        name: 'Plus',
        planPriceId: PLAN_PRICE,
        provider: 'stripe',
        credits: 100,
        amount: 499,
        currency: 'USD',
      },
    ]
    await route.fulfill({
      status: response.status(),
      headers: { 'content-type': 'application/json', 'x-tss-serialized': 'true' },
      body: JSON.stringify(await serializer.toCrossJSONAsync(envelope, { refs: new Map() })),
    })
  })
}

test('积分不足时选择订阅，首期积分到账后回到原结果页自动生成', async ({ page }) => {
  await stubTurnstile(page)
  await enableReading(page)
  const email = `subscribe-${newId()}@example.com`
  await register(page, email, 'Subscribe Visitor')
  const subscribed: string[] = []
  await offlineSubscription(page, email, subscribed)
  const generated: unknown[] = []
  await page.route('**/api/readings', async (route) => {
    generated.push(route.request().postDataJSON())
    await route.fulfill({
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
        'x-reading-id': '01900000-0000-7000-8000-000000000002',
      },
      body: REPORT_STREAM,
    })
  })

  await page.goto(TOOL)
  await fillDate(page, 'Date of birth', '1987-11-29')
  await page.getByRole('button', { name: 'Calculate' }).first().click()
  const card = page.getByTestId('reading-unlock')
  await card.getByRole('button', { name: /^AI reading · \d+ credits$/ }).click()
  const plan = page.getByTestId('reading-plan')
  await expect(plan).toContainText('Plus · 100 credits a month')
  await expect(plan).toContainText('$4.99/month')
  expect(generated).toEqual([])
  await plan.click()

  const stream = page.getByTestId('reading-stream')
  await expect(stream.getByText('is a master number.')).toBeVisible()
  expect(subscribed).toEqual(['stripe'])
  expect(generated).toHaveLength(1)
  expect(new URL(page.url()).search).toBe('')
})

test('外部构造的 unlock 链接只恢复输入，不自动扣费', async ({ page, baseURL }) => {
  await stubTurnstile(page)
  await enableReading(page)
  // 已登录、积分充足的访客：逻辑一旦放宽就会直接生成并扣费。会话直接写库（session-fixture.ts），
  // 不经注册页与外部人机验证（高负载下注册步骤曾超时）
  const visitor = await signedInVisitor(
    page.context(),
    new URL(baseURL ?? 'http://localhost:3000').origin,
    { credits: 100 },
  )
  // 本地没有支付凭据：注入积分包，否则解锁卡按「支付未开通」隐藏
  await offlinePayPal(page, visitor.email, [])
  let posted = 0
  await page.route(
    (url) => url.pathname === '/api/readings',
    (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      posted++
      return route.abort()
    },
  )
  const body = Buffer.from(
    JSON.stringify({
      v: 1,
      kind: 'numerology-full',
      share: { date: '1990-02-03' },
      returnTo: '/',
      exp: Date.now() + 60_000,
    }),
  ).toString('base64url')
  // 迁移前签发的令牌 returnTo 为首页：旧首页查询跳转（separate-landing-homepage design.md D4）301 到工具页并保留查询
  await page.goto(`/?unlock=${body}.forged`)
  await expect(page).toHaveURL((url) => url.pathname === TOOL)
  // 样例卡也可能显示相同的生命灵数，从复现结果的分享链接核对完整日期
  const result = page.locator('#life-path-result')
  await expect(result.getByRole('button', { name: 'Copy share link' })).toBeVisible()
  const shareField = result.getByLabel('Share link')
  await expect(shareField).toHaveValue(/#r=./)
  const shareUrl = new URL(await shareField.inputValue())
  expect(readShareFragment(shareUrl.hash)?.date).toBe('1990-02-03')
  await expect(result.getByRole('heading', { level: 2, name: 'Life Path 6' })).toBeVisible()
  // 等回跳参数清除、已登录报价可用后，再观察一秒以捕捉延迟发出的生成请求
  await expect(page).toHaveURL((url) => url.pathname === TOOL && url.search === '')
  const card = page.getByTestId('reading-unlock')
  await expect(card.getByRole('button', { name: /^AI reading · \d+ credits$/ })).toBeEnabled()
  await expect(card).not.toContainText('Sign in to continue')
  await expect(
    page.waitForRequest(
      (request) =>
        request.method() === 'POST' && new URL(request.url()).pathname === '/api/readings',
      { timeout: 1_000 },
    ),
    '外部链接不得延迟发出生成请求',
  ).rejects.toBeInstanceOf(errors.TimeoutError)
  expect(posted, '外部链接不得自动生成').toBe(0)
})

test('支付未开通（没有可购买的积分包）时不显示解锁卡，免费结果照常', async ({ page }) => {
  await stubTurnstile(page)
  await enableReading(page)
  await page.goto(TOOL)
  await fillDate(page, 'Date of birth', '1987-11-29')
  await page.getByRole('button', { name: 'Calculate' }).first().click()
  await expect(page.locator('#life-path-result')).toContainText('11')
  await expect(page.getByTestId('reading-unlock')).toHaveCount(0)
})

// 2026-11-18「版本 B」：新用户首次登录共 20 积分 = 注册赠送 15 + 当天每日 5。登录后回到公开结果页
// （不进 App 区）也要到账：验证邮箱时一并领取当天每日积分，解锁卡报价也为已登录访客检查每日积分。
test('新用户验证邮箱后经解锁卡登录回到结果页，首日共 20 积分并直接生成', async ({ page }) => {
  // 前置准备（管理员开启详批、新用户注册、发信与验证邮箱）在开发服务器上约 27 秒，默认 30 秒不够走到解锁卡
  //（2026-12-03 Nightly 与本地 trace 复现，卡在工具页水合前）。显式给上限，不加 retry
  test.setTimeout(90_000)
  await stubTurnstile(page)
  await enableReading(page)
  const email = `first-login-${newId()}@example.com`
  await register(page, email, 'First Login')
  await page.goto('/account')
  await page.getByRole('button', { name: 'Verify email to claim 15 credits' }).click()
  await expect(
    page.getByText('Verification email sent. Your credits will be added after verification.'),
  ).toBeVisible()
  await page.goto(await emailLink(email))
  await expect(page).toHaveURL(/\/account\/?$/)
  await page.context().clearCookies()
  await offlinePayPal(page, email, [])
  const generated: unknown[] = []
  await page.route('**/api/readings', async (route) => {
    generated.push(route.request().postDataJSON())
    await route.fulfill({
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
        'x-reading-id': '01900000-0000-7000-8000-000000000003',
      },
      body: REPORT_STREAM,
    })
  })

  await page.goto(TOOL)
  await fillDate(page, 'Date of birth', '1987-11-29')
  await page.getByRole('button', { name: 'Calculate' }).first().click()
  await page
    .getByTestId('reading-unlock')
    .getByRole('button', { name: /^AI reading · \d+ credits$/ })
    .click()
  await expect(page).toHaveURL(/\/login\?redirect=/)
  const form = page.getByRole('form', { name: 'Sign in with password' })
  await form.getByLabel('Email', { exact: true }).fill(email)
  await form.getByLabel('Password', { exact: true }).fill(PASSWORD)
  // 登录 → 回到结果页 → 报价与余额读取 → 发起生成，要经过整页跳转和几次服务端调用：等生成请求真正发出
  // （明确的等待条件），再看流式文本；不以固定的 5 秒等完整条链路
  const generating = page.waitForRequest('**/api/readings')
  await form.getByRole('button', { name: 'Sign in', exact: true }).click()

  // 20 积分足够一份 10 积分的详批：回到结果页直接生成，不经 App 区
  await generating
  await expect(page).toHaveURL((url) => url.pathname === TOOL)
  await expect(page.getByTestId('reading-stream').getByText('is a master number.')).toBeVisible()
  expect(generated).toHaveLength(1)
  const sql = fixtureDb()
  try {
    const owner = await actor(email)
    const grants = await sql`select source, amount from credit_grant
      where workspace_id = ${owner.workspaceId} and source in ('signup', 'daily') order by source`
    expect(grants).toEqual([
      { source: 'daily', amount: 5 },
      { source: 'signup', amount: 15 },
    ])
  } finally {
    await sql.end()
  }
})

test('已验证邮箱的用户只停留在公开结果页时，解锁卡报价也领取当天每日积分', async ({ page }) => {
  // 同上：管理员开启详批与新用户注册在开发服务器上占去大半默认时长
  test.setTimeout(90_000)
  await stubTurnstile(page)
  await enableReading(page)
  const email = `daily-offer-${newId()}@example.com`
  await register(page, email, 'Daily Offer')
  const sql = fixtureDb()
  try {
    // 直接在库中标记已验证：不经验证回调，因此只有解锁卡报价路径会发每日积分（无注册赠送）
    await sql`update "user" set email_verified = true where email = ${email}`
    await offlinePayPal(page, email, [])
    await page.goto(TOOL)
    await fillDate(page, 'Date of birth', '1987-11-29')
    await page.getByRole('button', { name: 'Calculate' }).first().click()
    const card = page.getByTestId('reading-unlock')
    await card.getByRole('button', { name: /^AI reading · \d+ credits$/ }).click()
    await expect(card.getByText('Your balance: 5 credits')).toBeVisible()
    const owner = await actor(email)
    const grants = await sql`select source, amount from credit_grant
      where workspace_id = ${owner.workspaceId} and source in ('signup', 'daily')`
    expect(grants).toEqual([{ source: 'daily', amount: 5 }])
    // 刷新后再次报价不重复发放：等刷新后的报价真正返回（余额显示出来）再查库，否则核对的是报价之前的状态，
    // 在途的报价请求也会在用例结束时被打断（route.fetch: Test ended）
    await page.reload()
    await fillDate(page, 'Date of birth', '1987-11-29')
    await page.getByRole('button', { name: 'Calculate' }).first().click()
    await card.getByRole('button', { name: /^AI reading · \d+ credits$/ }).click()
    await expect(card.getByText('Your balance: 5 credits')).toBeVisible()
    expect(
      await sql`select id from credit_grant where workspace_id = ${owner.workspaceId} and source = 'daily'`,
    ).toHaveLength(1)
  } finally {
    await sql.end()
  }
})
