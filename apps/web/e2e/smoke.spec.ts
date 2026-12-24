import { randomUUID } from 'node:crypto'
import { expect, type Page, test } from '@playwright/test'
import { completeOfflineCheckout } from './billing-actions-helper.ts'
import {
  APP_URL,
  fillMessage,
  login,
  message,
  register,
  signOutFromAccountMenu,
  simulateClientIp,
} from './fixtures.ts'
import { chooseOption } from './select.ts'
import { SMOKE_PACK_KEY, SMOKE_PACK_NAME } from './smoke-setup.ts'
import { stubTurnstile } from './turnstile.ts'

/**
 * 账单页余额：按文案键拼出整句，与元素全文精确比较（「100,000」不能满足「100」），不依赖余额数字所在的标签结构。
 * 本项目账单页余额是一整句（billing.tsx 的 billing_credit_balance，含冻结与欠账），所以不用模板的 billing_page_available。
 */
function availableCredits(page: Page, count: number) {
  return page
    .locator('#main')
    .getByText(
      fillMessage(message('billing_credit_balance'), { available: count, held: 0, debt: 0 }),
      {
        exact: true,
      },
    )
}

/** 账单页积分包按钮：billing_buy_pack 拼出「购买 + 包名 + 分隔」开头，金额随环境变化不比较 */
const packBuyLabel = new RegExp(
  `^${fillMessage(message('billing_buy_pack'), { name: SMOKE_PACK_NAME, amount: '' }).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
)

test('register, sign out/in, and buy a credit pack through the local provider', async ({
  page,
  context,
  baseURL,
}) => {
  const externalRequests: string[] = []
  // 后注册的 route 先执行：stubTurnstile 处理测试脚本，其余外部请求立即阻止。
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin === new URL(baseURL ?? '').origin) return route.continue()
    externalRequests.push(url.origin)
    await route.abort()
  })
  await stubTurnstile(page)
  await simulateClientIp(page)
  const email = `ci-smoke-${randomUUID()}@example.com`
  await register(page, email)
  await expect(page.getByTestId('current-user')).toContainText(email)
  await expect(
    page.locator('#main').getByText(message('app_personal_workspace'), { exact: true }),
  ).toBeVisible()
  // 电脑宽度经页头账户菜单退出（东方站用例在手机宽度下退出）
  await signOutFromAccountMenu(page, 'Workspace Owner')
  await login(page, email)
  await expect(page).toHaveURL(APP_URL)
  await expect(page.getByTestId('current-user')).toContainText(email)

  await page
    .locator('aside')
    .getByRole('link', { name: message('app_billing'), exact: true })
    .click()
  await expect(availableCredits(page, 0)).toBeVisible()
  const paymentMethod = page.getByRole('combobox', {
    name: message('billing_payment_method'),
    exact: true,
  })
  if (await paymentMethod.count()) await chooseOption(paymentMethod, 'paypal')
  const returned = page.waitForRequest((request) =>
    new URL(request.url()).pathname.endsWith('/billing-return'),
  )
  // 积分包一键结账：点击即跳转支付页，没有额外的确认步骤
  await completeOfflineCheckout(page, () =>
    page.getByRole('button', { name: packBuyLabel }).click(),
  )
  const providerRef = new URL((await returned).url()).searchParams.get('token')
  expect(providerRef?.startsWith('smoke:')).toBe(true)
  await expect(page).toHaveURL(/\/billing(?:\?|$)/)
  // 回跳不能发积分，必须经过真实 Webhook 管线确认付款。
  await expect(availableCredits(page, 0)).toBeVisible()
  for (let delivery = 0; delivery < 2; delivery++) {
    const response = await context.request.post('/api/billing/webhooks/paypal', {
      headers: { 'x-smoke-payment': 'local-fixture' },
      data: { providerRef },
    })
    expect(response.ok()).toBe(true)
  }
  await page.reload()
  await expect(availableCredits(page, 100)).toBeVisible()
  await expect(page.getByRole('table').getByRole('row')).toHaveCount(2)
  expect(externalRequests).toEqual([])
})

test('dev server serves the scripts pages are built from', async ({ request }) => {
  const response = await request.get('/@vite/client')
  expect(response.status()).toBe(200)
  expect(response.headers()['content-type']).toMatch(/javascript/)
})

// openspec add-dual-site-foundation 3.2：东方站登录与支付都回到发起页面，界面仍为韩语。
// 购买从만세력主工具页发起（separate-landing-homepage D1）：语言首页是落地页，旧首页带 checkout 的回跳
// 由 legacyHomeRedirect 301 到主工具页（D4，gate 单测覆盖），这里直接以工具页为发起页面。
// 本地用 east.localhost 访问东方站（features/site/site.ts），支付使用 smoke 的本地服务商。
test('east site sign-in and checkout return to the originating /ko/만세력 page', async ({
  browser,
  baseURL,
}) => {
  const east = new URL(baseURL ?? '')
  east.hostname = 'east.localhost'
  const context = await browser.newContext({ baseURL: east.origin })
  const page = await context.newPage()
  const externalRequests: string[] = []
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin === east.origin) return route.continue()
    // 东方站公开页按站点 token 加载 Cloudflare Web Analytics；离线冒烟只拦截，不算外部依赖
    if (url.origin === 'https://static.cloudflareinsights.com') return route.abort()
    externalRequests.push(url.origin)
    await route.abort()
  })
  await stubTurnstile(page)
  await simulateClientIp(page)
  const korean = async (path: RegExp) => {
    await expect(page).toHaveURL(path)
    await expect(page.locator('html')).toHaveAttribute('lang', 'ko')
  }

  const tool = `/ko/${encodeURI('만세력')}`
  const email = `ci-smoke-east-${randomUUID()}@example.com`
  // 东方站无前缀认证页是英文页面（东方站品牌），在英文注册、登录后回到韩语工具页
  await register(page, email)
  // 手机宽度经页头账户菜单退出
  await page.setViewportSize({ width: 390, height: 844 })
  await signOutFromAccountMenu(page, 'Workspace Owner')
  await page.setViewportSize({ width: 1280, height: 720 })
  await login(page, email, `/login?redirect=${encodeURIComponent(tool)}`)
  await korean(new RegExp(`^${east.origin}${tool}$`))

  // 公开页面的购买入口：/app?returnTo=&buy= 进入计费页后直接跳转支付页，
  // 支付回跳经 billing-return 回到发起页面
  await completeOfflineCheckout(page, async () => {
    await page.goto(`/app?returnTo=${encodeURIComponent(tool)}&buy=${SMOKE_PACK_KEY}`)
  })
  await korean(new RegExp(`^${east.origin}${tool}\\?checkout=success$`))
  expect(externalRequests).toEqual([])
  await context.close()
})

test('signed-out pricing purchase signs in and goes straight to checkout', async ({
  page,
  context,
  baseURL,
}) => {
  await stubTurnstile(page)
  await simulateClientIp(page)
  const email = `ci-smoke-pricing-${randomUUID()}@example.com`
  await register(page, email)
  const signedOut = await context.request.post('/api/auth/sign-out', {
    headers: { origin: baseURL ?? '' },
    data: {},
  })
  expect(signedOut.ok()).toBe(true)

  await page.goto('/pricing')
  await page
    .getByRole('article')
    .filter({ hasText: SMOKE_PACK_NAME })
    // 定价页改版（#153）后积分包按钮只有一个动词（pricing_pack_buy）
    .getByRole('link', { name: message('pricing_pack_buy'), exact: true })
    .click()
  await expect(page).toHaveURL(/\/login\?redirect=%2Fapp%3Fbuy%3D/)
  // 登录后回到 /app?buy=，进入计费页即跳转支付页，不需要再选择积分包；
  // 定价页的购买带回定价页的 returnTo（specs/multi-site），付款后回到 /pricing 而不是停在账单页
  await expect(page).toHaveURL(/returnTo%3D%252Fpricing/)
  await completeOfflineCheckout(page, () =>
    login(page, email, new URL(page.url()).pathname + new URL(page.url()).search),
  )
  await expect(page).toHaveURL(/\/pricing\?checkout=success$/)
})

// 触屏触控目标（add-ui-touch-targets 3.6）：粗指针下登录表单的输入框与提交按钮为 44。
// 项目改动：认证页布局（auth-layout.tsx）对输入框与按钮统一 min-h-11，鼠标设备同样为 44（线上现状）；模板断言鼠标为 36。
// 完整的触屏截图与其余高度断言在 touch-targets.spec.ts（按需运行）。
test('login controls are 44px on touch screens and with a mouse', async ({ browser, baseURL }) => {
  for (const [touch, height] of [
    [true, 44],
    [false, 44],
  ] as const) {
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 390, height: 844 },
      hasTouch: touch,
      isMobile: touch,
    })
    try {
      const page = await context.newPage()
      await stubTurnstile(page)
      await page.goto('/login')
      const form = page.getByRole('form', { name: message('auth_sign_in_with_password') })
      await expect(form).toBeVisible()
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(touch)
      const heights = await form
        .locator('input:visible, button[type="submit"]')
        .evaluateAll((elements) => elements.map((element) => (element as HTMLElement).offsetHeight))
      expect(heights.length, '邮箱、密码与提交按钮').toBeGreaterThanOrEqual(3)
      for (const h of heights) expect(h).toBe(height)
    } finally {
      await context.close()
    }
  }
})

test('component preview is not served when UI_PREVIEW is off (production parity)', async ({
  request,
}) => {
  // playwright.smoke.config.ts 以 UI_PREVIEW=false 启动，与 production 不设该变量等价
  for (const path of ['/dev/ui', '/zh/dev/ui']) {
    const response = await request.get(path)
    expect(response.status(), path).toBe(404)
  }
})
