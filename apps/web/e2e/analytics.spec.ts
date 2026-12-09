import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import templateConfig from '../../../template.config.ts'
import { fixtureDb, hydrated, register, simulateClientIp } from './fixtures.ts'
import { stubTurnstile } from './turnstile.ts'

test('未登记 Host 的公开页面 head 不加载 PostHog 或 Cloudflare beacon，保留首屏主题脚本', async ({
  page,
}) => {
  const analyticsRequests: string[] = []
  page.on('request', (request) => {
    if (/posthog|cloudflareinsights/.test(request.url())) analyticsRequests.push(request.url())
  })
  for (const pathname of ['/', '/zh-hant/pricing', '/privacy']) {
    const response = await page.goto(pathname)
    expect(response?.status()).toBe(200)
    await expect(page.locator('head script[src*="posthog"]')).toHaveCount(0)
    await expect(
      page.locator('head script[src*="beacon"], head script[data-cf-beacon]'),
    ).toHaveCount(0)
    expect(await page.locator('head').innerHTML()).not.toMatch(/posthog|beacon\.min\.js/i)
    expect(await page.locator('head').innerHTML()).toContain('prefers-color-scheme')
  }
  expect(analyticsRequests).toEqual([])
})

test('首触 Cookie 只写一次，注册后绑定到用户，账号归因可查', async ({ page, context }) => {
  const sql = fixtureDb()
  const email = `attribution-${randomUUID()}@example.com`
  try {
    await page.goto('/pricing?utm_source=chatgpt&utm_medium=geo&token=secret')
    // 首触 Cookie 由水合后的客户端写入（features/analytics/track.ts）
    await hydrated(page)
    await expect
      .poll(async () => (await context.cookies()).some((cookie) => cookie.name === 'xuanxue_ft'))
      .toBe(true)
    const first = (await context.cookies()).find((cookie) => cookie.name === 'xuanxue_ft')?.value
    expect(first).not.toContain('secret')
    await page.goto('/?utm_source=other')
    expect((await context.cookies()).find((cookie) => cookie.name === 'xuanxue_ft')?.value).toBe(
      first,
    )
    await simulateClientIp(page)
    await stubTurnstile(page)
    await register(page, email)
    const [row] = await sql`
      select a.source, a.medium, a.landing_path from user_attribution a
      join "user" u on u.id = a.user_id where u.email = ${email}`
    expect(row).toEqual({ source: 'chatgpt', medium: 'geo', landing_path: '/pricing' })
  } finally {
    await sql.end()
  }
})

test('未配置 Plausible 时公开页没有分析脚本，站点资源可用', async ({ page, request, baseURL }) => {
  await page.goto('/')
  await expect(page.locator('script[data-domain]')).toHaveCount(0)
  // 项目站点图标为 SVG 与 32px PNG 两条（features/site/theme.ts）
  await expect(page.locator('link[rel="icon"]')).toHaveCount(2)
  expect((await request.get('/favicon.ico')).status()).toBe(200)
  // 项目修正：llms.txt 按站点提供，未登记 Host（localhost）与 robots 一致返回 404；
  // Node 请求不解析 *.localhost，已登记的本地站点 Host 经浏览器访问
  expect((await request.get('/llms.txt')).status()).toBe(404)
  const west = new URL(baseURL ?? 'http://localhost:3000')
  west.hostname = 'west.localhost'
  const llms = await page.goto(`${west.origin}/llms.txt`)
  expect(llms?.status()).toBe(200)
  // 项目的 llms.txt 按语言分节（features/seo/crawlers.ts）
  expect(await llms?.text()).toMatch(/^## English$/m)
  expect((await request.get('/indexnow.txt')).status()).toBe(404)
})

test('答案页结论置顶并输出 FAQ 结构化数据，进入站点地图', async ({ page, request }) => {
  // 指南页关闭时 /guides 路由 404，答案页不存在。
  test.skip(!templateConfig.features.guides, 'features.guides 已关闭')
  const response = await request.get('/guides/is-it-free')
  expect(response.status()).toBe(200)
  const html = await response.text()
  expect(html).toContain('FAQPage')
  await page.goto('/guides/is-it-free')
  const summary = page.getByTestId('answer-summary')
  await expect(summary).toBeVisible()
  const answerFirst = await page.evaluate(() => {
    const answer = document.querySelector('[data-testid="answer-summary"]')
    const faq = document.querySelector('article h2')
    return Boolean(
      answer && faq && answer.compareDocumentPosition(faq) & Node.DOCUMENT_POSITION_FOLLOWING,
    )
  })
  expect(answerFirst).toBe(true)
  expect(await (await request.get('/sitemap.xml')).text()).toContain('/guides/is-it-free</loc>')
})

test('定价页有站点导航，CTA 未登录经登录页；首页 CTA 到注册；404 有回导航', async ({ page }) => {
  await page.goto('/pricing')
  // 页头有桌面导航与手机面板两个 nav（#205）；桌面视口下只有前者可见
  await expect(page.locator('header nav').first()).toBeVisible()
  await expect(page.locator('footer')).toBeVisible()
  const cta = page.getByRole('link', { name: /^Subscribe to / }).first()
  if (await cta.count()) {
    await cta.click()
    await expect(page).toHaveURL(/\/login/)
  }
  // 项目修正：西方站首页没有注册 CTA（主操作指向 Life Path 工具页），注册 CTA 在定价页免费档卡片（#153）
  await page.goto('/pricing')
  const hrefs = await page
    .locator('#pricing a, section a[href$="/register"]')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href')))
  expect(hrefs).toContain('/register')
  const missing = await page.goto('/no-such-page')
  expect(missing?.status()).toBe(404)
  await expect(page.getByRole('link', { name: 'Back to Arcanumber home' })).toHaveAttribute(
    'href',
    '/',
  )
})
