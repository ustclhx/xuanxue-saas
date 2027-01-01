import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { errors, expect, type Page, test } from '@playwright/test'
import { capture, grant, hold } from '@xuanxue/credits'
import { reading } from '@xuanxue/db'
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
import {
  adminMessage,
  emailCode,
  emailLink,
  fixtureDb,
  hydrated,
  message,
  PASSWORD,
  register,
} from './fixtures.ts'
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
    await sql`delete from setting where key in ('readings.numerology-full.modelKey', 'readings.bazi-full.modelKey', 'readings.saju-full.modelKey')`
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
async function enableReading(page: Page, kinds = ['numerology-full']) {
  const email = `reading-admin-${newId()}@example.com`
  await register(page, email, 'Readings Admin')
  const sql = fixtureDb()
  try {
    await sql`update "user" set role = 'admin' where email = ${email}`
  } finally {
    await sql.end()
  }
  await page.goto('/admin/settings')
  await hydrated(page)
  const form = page.getByRole('form', { name: adminMessage('admin_paid_readings'), exact: true })
  await expect(form).toHaveCount(1)
  // 模型选择已改为 @xuanxue/ui 的 Select（模板 0.3.0），不能用原生 selectOption
  for (const kind of kinds) await chooseOption(form.locator(`#reading-model-${kind}`), MODEL_KEY)
  await form
    .getByRole('button', { name: adminMessage('admin_save_paid_readings'), exact: true })
    .click()
  await expect(form.getByRole('status')).toHaveText(adminMessage('admin_paid_readings_saved'))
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

/** 判断是否为解锁卡报价请求（公开 GET getReadingOffer 或已登录点击前的 POST checkReadingOffer） */
const isOfferFn = (url: string) => {
  const id = serverFnId(url)
  return id.includes('getReadingOffer') || id.includes('checkReadingOffer')
}

/**
 * 离线 PayPal：报价中注入本测试的积分包（本地没有 PayPal 凭据，readiness 为不可用）；
 * Checkout 返回 billing-return 地址，自动 capture 时模拟入账。其余 Server Function 照常访问真实服务。
 */
async function offlinePayPal(page: Page, email: string, purchases: string[]) {
  await page.route('**/_serverFn/**', async (route) => {
    const request = route.request()
    const offerFn = isOfferFn(request.url())
    if (request.method() === 'POST' && !offerFn) {
      if (!request.postData()) return route.continue()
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
    // 只改写解锁卡的报价（含已登录点击前校验 checkReadingOffer）；其余照常
    if (!offerFn) return route.continue()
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
  await expect(card.getByTestId('reading-price')).toContainText('10 credits')
  await expect(card.getByTestId('reading-price')).toContainText('$0.60')
  await expect(card.getByRole('listitem').first()).toHaveText('Overview')
  // 未登录且注册赠送够付（unlock-login-funnel）：按钮为「免费获取」，价格仍显示
  await expect(
    card.getByText('Eligible first sign\u2011ups get 15 credits\u00a0— so this reading is free'),
  ).toBeVisible()
  await card.getByRole('button', { name: 'Get it free' }).click()

  // 未登录：本语言登录页，redirect 带签名的 unlock 参数；已有账号的人切回原登录界面
  await expect(page).toHaveURL(/\/login\?redirect=%2Flife-path-number%3Funlock%3D/)
  await expect(page.getByRole('heading', { name: 'Your full numerology reading' })).toBeVisible()
  // 水合后页脚按钮才可用（邮箱入口按钮在水合前保持禁用）
  await expect(page.getByRole('button', { name: 'Continue with email' })).toBeEnabled()
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  const form = page.getByRole('form', { name: 'Sign in with password' })
  await form.getByLabel('Email', { exact: true }).fill(email)
  await form.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await form.getByRole('button', { name: 'Sign in', exact: true }).click()

  // 回到结果页（工具页，令牌的 returnTo 为发起时的路径）：输入恢复，积分不足 → 积分包
  // 填写内容暂存在本标签页，不写进地址（事项 391 复审）
  await expect(page).toHaveURL((url) => url.pathname === TOOL && !url.search && !url.hash, {
    timeout: 30_000,
  })
  await expect(page.locator('input[name="birthDate"]').first()).toHaveValue('1987-11-29')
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
  await hydrated(page)
  await expect(page.locator('main form button[type="submit"]').first()).toBeVisible()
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
    const offerFn = isOfferFn(request.url())
    if (request.method() === 'POST' && !offerFn) {
      if (!request.postData()) return route.continue()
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
    if (!offerFn) return route.continue()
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
  // 付款会整页跳转。先确认回跳和自动生成请求，再从响应到达时开始验证流式内容。
  const [response] = await Promise.all([
    page.waitForResponse(
      (res) => new URL(res.url()).pathname === '/api/readings' && res.request().method() === 'POST',
    ),
    page.waitForURL(/\/life-path-number\?unlock=[\w.-]+&checkout=success/),
    plan.click(),
  ])
  expect(response.status()).toBe(200)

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
  await expect(page).toHaveURL(/\/account\?lang=en$/)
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
  await page.getByTestId('reading-unlock').getByRole('button', { name: 'Get it free' }).click()
  await expect(page).toHaveURL(/\/login\?redirect=/)
  // 水合后页脚按钮才可用（邮箱入口按钮在水合前保持禁用）
  await expect(page.getByRole('button', { name: 'Continue with email' })).toBeEnabled()
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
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

// unlock-login-funnel：未登录访客点「免费获取」→ 解锁登录页（Google 主按钮，邮箱收起）→ 邮箱验证码新注册
// → 注册赠送与当天每日积分当场到账 → 回到结果页自动生成。直接打开的登录页不受影响。
test('新访客从解锁登录页用邮箱验证码注册，回到结果页免费生成', async ({ page }) => {
  await stubTurnstile(page)
  await enableReading(page)
  await offlinePayPal(page, 'unused@example.com', [])
  const generated: unknown[] = []
  await page.route('**/api/readings', async (route) => {
    generated.push(route.request().postDataJSON())
    await route.fulfill({
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
        'x-reading-id': '01900000-0000-7000-8000-000000000004',
      },
      body: REPORT_STREAM,
    })
  })
  const email = `unlock-otp-${newId()}@example.com`

  await page.goto(TOOL)
  await fillDate(page, 'Date of birth', '1987-11-29')
  await page.getByRole('button', { name: 'Calculate' }).first().click()
  const card = page.getByTestId('reading-unlock')
  await expect(
    card.getByText('Eligible first sign\u2011ups get 15 credits\u00a0— so this reading is free'),
  ).toBeVisible()
  await expect(card.getByTestId('reading-price')).toContainText('10 credits')
  await card.getByRole('button', { name: 'Get it free' }).click()

  await expect(page).toHaveURL(/\/login\?redirect=/)
  const unlockLogin = page.url()
  await expect(page.getByTestId('unlock-sign-in')).toBeAttached()
  await expect(
    page.getByText(
      'Eligible first sign\u2011ups get 15 credits (once per email; some email domains excluded), so this reading is free.',
    ),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Continue with email' }).click()
  await expect(page.getByLabel('Email', { exact: true })).toBeFocused()
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByRole('button', { name: 'Send code' }).click()
  // 发信完成、表单切到填验证码后再取验证码（同 fixtures.loginOtp）
  await expect(page.getByLabel('Verification code')).toBeVisible({ timeout: 30_000 })
  await page.getByLabel('Verification code').fill(await emailCode(email))
  await page
    .getByTestId('unlock-sign-in')
    .getByRole('button', { name: 'Continue', exact: true })
    .click()

  await expect(page.getByTestId('reading-stream').getByText('is a master number.')).toBeVisible({
    timeout: 30_000,
  })
  expect(generated).toHaveLength(1)
  const sql = fixtureDb()
  try {
    const grants = await sql`select g.source, g.amount from credit_grant g
      join "user" u on u.id = g.workspace_id
      where u.email = ${email} and g.source in ('signup', 'daily') order by g.source`
    expect(grants).toEqual([
      { source: 'daily', amount: 5 },
      { source: 'signup', amount: 15 },
    ])
  } finally {
    await sql.end()
  }

  // 已登录后重开这条解锁登录链接：免费说明只给未登录访客，显示普通登录页
  await page.goto(unlockLogin)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByTestId('unlock-sign-in')).toHaveCount(0)

  // 直接打开的登录页仍是原样
  await page.context().clearCookies()
  await page.goto('/login')
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByTestId('unlock-sign-in')).toHaveCount(0)
})

// 审查 r1：价格是运行时设置。后台把详批调到超过注册赠送后，卡片、解锁登录页与注册页提示都不写免费（走真实报价，不注入价格）
test('详批价格调到超过注册赠送时，卡片、登录页与注册页都不写免费', async ({ page }) => {
  test.setTimeout(180_000)
  await stubTurnstile(page)
  await enableReading(page)
  await offlinePayPal(page, 'unused@example.com', [])
  const sql = fixtureDb()
  try {
    await sql`insert into setting (id, key, value) values (${newId()}, 'readings.numerology-full.credits', ${sql.json(16)})
      on conflict (key) do update set value = excluded.value`
    // 设置经 KV 缓存最多 60 秒：轮询到报价变成 16 积分
    await expect
      .poll(
        async () => {
          await page.goto(TOOL)
          await fillDate(page, 'Date of birth', '1987-11-29')
          await page.getByRole('button', { name: 'Calculate' }).first().click()
          return page.getByTestId('reading-price').textContent({ timeout: 15_000 })
        },
        { timeout: 120_000, intervals: [5_000] },
      )
      .toContain('16 credits')
    const card = page.getByTestId('reading-unlock')
    await expect(card).not.toContainText(/free/i)
    await card.getByRole('button', { name: 'AI reading · 16 credits' }).click()
    await expect(page).toHaveURL(/\/login\?redirect=/)
    await expect(page.getByTestId('unlock-sign-in')).toBeAttached()
    await expect(page.locator('main')).toContainText('This reading needs 16 credits')
    await expect(page.locator('main')).not.toContainText(/free/i)
    await page.goto(page.url().replace('/login?', '/register?'))
    await expect(page.getByTestId('unlock-register-hint')).toBeVisible()
    await expect(page.locator('main')).not.toContainText(/free/i)
  } finally {
    await sql`delete from setting where key = 'readings.numerology-full.credits'`
    await sql.end()
  }
})

/**
 * 从解锁卡进入的登录页保持本站语言前缀与品牌（两站各语言，手机与桌面）：解锁卡整页跳到本语言登录页；
 * 切到「已有账号？登录」后注册链接仍带同一前缀。东方站各语言的工具页经 east.localhost 访问（features/site/site.ts）。
 */
const UNLOCK_ENTRIES = [
  {
    site: 'east',
    path: '/zh-hant/八字排盤',
    login: '/zh-hant/login',
    brand: '干支日',
    signIn: '登入',
  },
  {
    site: 'east',
    path: '/zh-hans/八字排盘',
    login: '/zh-hans/login',
    brand: '干支日',
    signIn: '登录',
  },
  { site: 'east', path: '/ko/만세력', login: '/ko/login', brand: '간지데이', signIn: '로그인' },
  { site: 'east', path: '/ja/四柱推命', login: '/ja/login', brand: '干支日', signIn: 'ログイン' },
  // 东方站英文工具页进英文登录页（无前缀 /login），品牌是东方站的 Ganjiday
  {
    site: 'east',
    path: '/bazi-calculator',
    login: '/login',
    brand: 'Ganjiday',
    signIn: message('auth_sign_in'),
  },
  {
    site: 'west',
    path: TOOL,
    login: '/login',
    brand: 'Arcanumber',
    signIn: message('auth_sign_in'),
  },
  {
    site: 'west',
    path: '/es/numero-de-vida',
    login: '/es/login',
    brand: 'Arcanumber',
    signIn: 'Iniciar sesión',
  },
] as const

test('从解锁卡进入的登录页保持两站各语言的前缀与品牌', async ({ page, baseURL }) => {
  test.setTimeout(300_000)
  await stubTurnstile(page)
  // 东西两站详批都选夹具模型
  await enableReading(page, ['numerology-full', 'bazi-full', 'saju-full'])
  await offlinePayPal(page, 'unused@example.com', [])
  // 拦截后的转发由 Node 发出、不解析 *.localhost：改发 localhost 并保留原 Host（站点按 Host 识别）
  await page.route('**/_serverFn/**', async (route) => {
    const url = new URL(route.request().url())
    if (!url.hostname.endsWith('.localhost')) return route.fallback()
    const host = url.host
    url.hostname = 'localhost'
    const override = { url: url.toString(), headers: { ...route.request().headers(), host } }
    if (route.request().method() !== 'POST') return route.fallback(override)
    return route.fulfill({ response: await route.fetch(override) })
  })
  const origin = (site: string) => {
    const url = new URL(baseURL ?? 'http://localhost:3000')
    url.hostname = `${site}.localhost`
    return url.origin
  }

  for (const [index, entry] of UNLOCK_ENTRIES.entries()) {
    // 手机宽度为主，东方站韩语与英文另看桌面
    const sizes =
      entry.path === '/ko/만세력' || entry.path === '/bazi-calculator'
        ? [
            { width: 390, height: 844 },
            { width: 1440, height: 900 },
          ]
        : [{ width: 390, height: 844 }]
    for (const size of sizes) {
      await page.setViewportSize(size)
      await page.goto(`${origin(entry.site)}${encodeURI(entry.path)}`)
      const submit = page.locator('form button[type="submit"]').first()
      await expect(submit).toBeEnabled({ timeout: 60_000 })
      const segmented = (await page.locator('[data-part="year"]').count()) > 0
      const part = (name: string) =>
        page.locator(segmented ? `[data-part="${name}"]` : `input[name="${name}"]`).first()
      await part('year').fill('1990')
      await part('month').fill('5')
      await part('day').fill('15')
      const hour = segmented ? part('hour') : page.locator('input[placeholder="10"]').first()
      if (await hour.count()) {
        await hour.fill('10')
        await (segmented ? part('minute') : page.locator('input[placeholder="30"]').first()).fill(
          '30',
        )
      }
      await submit.click()
      const button = page.getByTestId('reading-unlock').getByTestId('reading-unlock-button')
      await expect(button).toBeEnabled({ timeout: 60_000 })
      await button.click()

      // 整页跳到本站、本语言的登录页，品牌是本站
      await expect(page).toHaveURL((url) => url.pathname === entry.login, { timeout: 30_000 })
      expect(new URL(page.url()).host, `${index} 站点`).toBe(new URL(origin(entry.site)).host)
      // 第一跳的回跳地址就是发起解锁的工具页，带解锁令牌
      const redirect = new URL(page.url()).searchParams.get('redirect') ?? ''
      const back = new URL(redirect, origin(entry.site))
      expect(decodeURI(back.pathname), `${entry.path} 回跳页`).toBe(entry.path)
      expect(back.searchParams.get('unlock'), `${entry.path} 解锁令牌`).toBeTruthy()
      await expect(page.getByTestId('unlock-sign-in')).toBeAttached()
      await expect(page.locator('main > a').first(), `${entry.path} 品牌`).toHaveText(entry.brand)
      // 「已有账号？登录」后的注册链接保留同一语言前缀与回跳
      // 登录页整页加载，按钮要等水合后才会启用。
      await hydrated(page)
      const signIn = page.getByRole('button', { name: entry.signIn, exact: true })
      await expect(signIn).toBeEnabled()
      await signIn.click()
      const registerHref = await page.locator(`a[href*="register"]`).last().getAttribute('href')
      const register = new URL(registerHref ?? '', origin(entry.site))
      expect(register.pathname, `${entry.path} 注册链接`).toBe(
        entry.login.replace('/login', '/register'),
      )
      // 注册链接带的回跳地址与登录页的完全一致（解析后比对，空值或改写都不通过）
      expect(register.searchParams.get('redirect'), `${entry.path} 注册回跳`).toBe(redirect)
    }
  }
})

// 审查 r2：赠送黑名单里的邮箱首次注册拿不到赠送（规则不变）。从解锁登录页注册后回到结果页，
// 不自动生成、进入积分包；登录页文案已写明「符合条件」与「部分邮箱域名不参与」，没有对这类邮箱承诺
test('赠送黑名单邮箱从解锁登录页注册：不到账、不自动生成，文案不对其承诺', async ({ page }) => {
  test.setTimeout(120_000)
  await stubTurnstile(page)
  await enableReading(page)
  await offlinePayPal(page, 'unused@example.com', [])
  const generated: unknown[] = []
  await page.route('**/api/readings', async (route) => {
    generated.push(route.request().postDataJSON())
    await route.abort()
  })
  const sql = fixtureDb()
  try {
    await sql`insert into setting (id, key, value) values (${newId()}, 'billing.signupBonusDomainBlacklist', ${sql.json(['blocked.example'])})
      on conflict (key) do update set value = excluded.value`
    const email = `unlock-blocked-${newId()}@blocked.example`
    await page.goto(TOOL)
    await fillDate(page, 'Date of birth', '1987-11-29')
    await page.getByRole('button', { name: 'Calculate' }).first().click()
    await page.getByTestId('reading-unlock').getByRole('button', { name: 'Get it free' }).click()
    await expect(page).toHaveURL(/\/login\?redirect=/)
    await expect(page.locator('main')).toContainText('some email domains excluded')
    await page.getByRole('button', { name: 'Continue with email' }).click()
    await page.getByLabel('Email', { exact: true }).fill(email)
    await page.getByRole('button', { name: 'Send code' }).click()
    await expect(page.getByLabel('Verification code')).toBeVisible({ timeout: 30_000 })
    await page.getByLabel('Verification code').fill(await emailCode(email))
    await page
      .getByTestId('unlock-sign-in')
      .getByRole('button', { name: 'Continue', exact: true })
      .click()

    // 回到结果页：没有注册赠送，余额不够，积分包上方一句原因，显示积分包，不自动生成
    await expect(page.getByTestId('reading-pack').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('reading-bonus-reason')).toHaveText(
      "This email domain isn't eligible for signup credits, so this reading isn't free.",
    )
    expect(generated).toEqual([])
    const grants =
      await sql`select g.source from credit_grant g join "user" u on u.id = g.workspace_id
      where u.email = ${email} and g.source = 'signup'`
    expect(grants).toEqual([])
  } finally {
    await sql`delete from setting where key = 'billing.signupBonusDomainBlacklist'`
    await sql.end()
  }
})

// 审查 r1：Gmail 别名实际走一次解锁登录回跳。基础地址已领过注册赠送（两站共享、按规范化邮箱去重），
// 别名注册拿不到赠送：回到结果页看到原因与积分包，不发起生成
test('Gmail 别名从解锁登录页注册：基础地址已领过赠送，回结果页说明原因、不自动生成', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await stubTurnstile(page)
  await enableReading(page)
  await offlinePayPal(page, 'unused@example.com', [])
  const generated: unknown[] = []
  await page.route('**/api/readings', async (route) => {
    generated.push(route.request().postDataJSON())
    await route.abort()
  })
  const local = `unlockalias${newId().replaceAll('-', '')}`
  const base = `${local}@gmail.com`
  const alias = `${local.slice(0, 6)}.${local.slice(6)}+unlock@gmail.com`
  const baseId = newId()
  const sql = fixtureDb()
  const db = actionDb()
  try {
    // 基础地址的账户与个人空间，以及与发放同一规则的注册赠送记录（sourceRef = 规范化邮箱的 SHA-256）
    await sql`insert into "user" (id, name, email, email_verified, site)
      values (${baseId}, 'Alias base', ${base}, true, 'west')`
    await sql`insert into organization (id, name, slug, is_personal, site)
      values (${baseId}, 'Alias base', ${`alias-base-${baseId}`}, true, 'west')`
    await grant(db, {
      workspaceId: baseId,
      source: 'signup',
      sourceRef: createHash('sha256').update(base).digest('hex'),
      amount: 15,
    })

    await page.goto(TOOL)
    await fillDate(page, 'Date of birth', '1987-11-29')
    await page.getByRole('button', { name: 'Calculate' }).first().click()
    await page.getByTestId('reading-unlock').getByRole('button', { name: 'Get it free' }).click()
    await expect(page).toHaveURL(/\/login\?redirect=/)
    await page.getByRole('button', { name: 'Continue with email' }).click()
    await page.getByLabel('Email', { exact: true }).fill(alias)
    await page.getByRole('button', { name: 'Send code' }).click()
    await expect(page.getByLabel('Verification code')).toBeVisible({ timeout: 30_000 })
    await page.getByLabel('Verification code').fill(await emailCode(alias))
    await page
      .getByTestId('unlock-sign-in')
      .getByRole('button', { name: 'Continue', exact: true })
      .click()

    // 回到结果页：积分包上方说明这个邮箱已领过，显示积分包，不自动生成
    await expect(page.getByTestId('reading-pack').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('reading-bonus-reason')).toHaveText(
      "This email has already received signup credits, so this reading isn't free.",
    )
    expect(generated).toEqual([])
    const grants =
      await sql`select g.source from credit_grant g join "user" u on u.id = g.workspace_id
      where u.email = ${alias} and g.source = 'signup'`
    expect(grants).toEqual([])
  } finally {
    await db.$client.end()
    await sql.end()
  }
})

test.describe('生成中断流后找回已有报告（事项 504）', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  const delta = (text: string) => `data: ${JSON.stringify({ type: 'text-delta', delta: text })}\n\n`

  /** 真实的上游连接：由用例决定何时掐断或正常结束，浏览器收到的就是断网时的读取错误 */
  async function upstream(readingId: string) {
    let posts = 0
    let finish = (_end: 'drop' | 'error') => {}
    const server = createServer((_request, response) => {
      posts++
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'x-reading-id': readingId,
      })
      response.write(delta('## Overview\n\nPartial text before the drop.'))
      finish = (end) => {
        if (end === 'drop') response.destroy()
        else response.end(`data: ${JSON.stringify({ type: 'error', errorText: 'x' })}\n\n`)
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return {
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
      posts: () => posts,
      finish: (end: 'drop' | 'error') => finish(end),
      close: () => {
        server.closeAllConnections()
        server.close()
      },
    }
  }

  /** 已登录、有 15 积分（10 + 当天每日 5）的访客点生成；服务端已建报告并扣了 10 分，剩 5 分 */
  async function startReading(page: Page, baseURL: string | undefined) {
    await stubTurnstile(page)
    await enableReading(page)
    const visitor = await signedInVisitor(page.context(), new URL(baseURL ?? '').origin, {
      credits: 10,
    })
    await offlinePayPal(page, visitor.email, [])
    const readingId = newId()
    const source = await upstream(readingId)
    await page.route('**/api/readings', (route) => route.continue({ url: source.url }))

    await page.goto(TOOL)
    await fillDate(page, message('numerology_date_label'), '1987-11-29')
    await page
      .getByRole('button', { name: message('numerology_calculate') })
      .first()
      .click()
    const unlock = page.getByTestId('reading-unlock-button')
    await expect(unlock).toBeEnabled()
    const db = actionDb()
    try {
      await db.insert(reading).values({
        id: readingId,
        workspaceId: visitor.workspaceId,
        userId: visitor.userId,
        kind: 'numerology-full',
        inputHash: readingId,
        input: { year: 1987, month: 11, day: 29 },
        locale: 'en',
        engineVersion: 'e2e',
        promptVersion: 'numerology-full.v6',
        modelKey: MODEL_KEY,
        credits: 10,
      })
    } finally {
      await db.$client.end()
    }
    await unlock.click()
    const stream = page.getByTestId('reading-stream')
    await expect(stream).toContainText('Partial text before the drop.')
    await spend(visitor, 10)
    return { source, readingId, stream }
  }

  async function spend(visitor: { workspaceId: string; userId: string }, amount: number) {
    const db = actionDb()
    try {
      const { id } = await hold(db, { ...visitor, amount, refType: 'ai_message', refId: newId() })
      await capture(db, { workspaceId: visitor.workspaceId, holdId: id, actualAmount: amount })
    } finally {
      await db.$client.end()
    }
  }

  async function finishReading(readingId: string) {
    const sql = fixtureDb()
    try {
      await sql`update reading set status = 'ready', content = ${'## Overview\n\nThe complete saved report.'}
        where id = ${readingId}`
    } finally {
      await sql.end()
    }
  }

  test('手机上流中途断开、网络恢复后显示完整报告，不出错误', async ({ page, baseURL }) => {
    test.setTimeout(90_000)
    const { source, readingId, stream } = await startReading(page, baseURL)
    try {
      await page.context().setOffline(true)
      source.finish('drop')
      // 断网期间先有几次读取失败：仍是「生成中」，已收到的正文还在
      await page.waitForEvent('requestfailed', (request) =>
        serverFnId(request.url()).includes('getReading_'),
      )
      await expect(stream.getByRole('status')).toHaveText(message('readings_generating'))
      await expect(stream).toContainText('Partial text before the drop.')
      await expect(page.getByTestId('reading-unlock')).toHaveCount(0)
      await finishReading(readingId)
      await page.context().setOffline(false)
      await expect(stream).toContainText('The complete saved report.', { timeout: 15_000 })
      await expect(
        stream.getByRole('link', { name: message('readings_open_report') }),
      ).toHaveAttribute('href', new RegExp(`/readings/${readingId}`))
      expect(source.posts()).toBe(1)
    } finally {
      source.close()
    }
  })

  test('扣完剩 5 分点重试：打开已有报告，不出积分包、不再生成', async ({ page, baseURL }) => {
    test.setTimeout(90_000)
    const { source, readingId, stream } = await startReading(page, baseURL)
    try {
      // 流带错误结束、又读不到保存状态：页面按失败显示，而报告其实写完了
      await page.route(
        (url) =>
          url.pathname.includes('/_serverFn/') && serverFnId(url.href).includes('getReading_'),
        (route) => route.abort(),
        { times: 1 },
      )
      source.finish('error')
      const alert = page.getByTestId('reading-unlock').getByRole('alert')
      await expect(alert).toContainText(message('readings_generate_failed'))
      await finishReading(readingId)
      await alert.getByRole('button', { name: message('readings_retry') }).click()
      await expect(stream).toContainText('The complete saved report.')
      await expect(page.getByTestId('reading-pack')).toHaveCount(0)
      expect(source.posts()).toBe(1)
    } finally {
      source.close()
    }
  })
})
