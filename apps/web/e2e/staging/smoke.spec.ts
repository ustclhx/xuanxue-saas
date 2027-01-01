import { randomUUID } from 'node:crypto'
import { expect, type Locator, type Page, test } from '@playwright/test'
import { message } from '../fixtures.ts'
import { expectStaticFileCaching } from '../static-cache.ts'

/**
 * 认证页 fieldset 在 hydration 前保持 disabled。发布刚生效时曾两次出现 30 秒内未 hydration
 * （2026-10-14/15 的 staging 发布），且没有 trace 可查；导航前开始记录页面错误与失败的同源请求，
 * 首次超时打 warning 后刷新重试一次。真实 hydration 缺陷刷新后仍会失败，不会被掩盖。
 */
function collectProblems(page: Page): string[] {
  const problems: string[] = []
  const origin = new URL(process.env.STAGING_URL ?? 'http://localhost').origin
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text()}`)
  })
  page.on('requestfailed', (request) => {
    if (request.url().startsWith(origin))
      problems.push(`requestfailed: ${request.url()} ${request.failure()?.errorText ?? ''}`)
  })
  page.on('response', (response) => {
    if (response.url().startsWith(origin) && response.status() >= 400)
      problems.push(`response ${response.status()}: ${response.url()}`)
  })
  return problems
}

async function waitHydrated(page: Page, field: Locator, problems: string[]) {
  for (const attempt of [1, 2]) {
    try {
      await expect(field).toBeEnabled({ timeout: 15_000 })
      return
    } catch (error) {
      const detail = problems.join('\n') || '(no page errors or failed same-origin requests)'
      if (attempt === 2)
        throw new Error(`Register page never hydrated:\n${detail}`, { cause: error })
      // GitHub Actions 注解：重试通过时仍能在 run 摘要中看到这次未 hydration
      console.log(
        `::warning::Register page not hydrated after 15s, reloading once:%0A${detail.replaceAll('\n', '%0A')}`,
      )
      problems.length = 0
      await page.reload()
    }
  }
}

// 西方站首页是品牌落地页，Life Path 计算器在 /life-path-number（openspec separate-landing-homepage D1）
test('首页渲染', async ({ page }) => {
  const response = await page.goto('/')
  expect(response?.status()).toBe(200)
  // 首页 Title 自 SEO 修复（#236）起为「Numerology & Tarot Calculators, Free | Arcanumber」
  await expect(page).toHaveTitle(/\| Arcanumber$/)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.locator('a[href="/life-path-number"]').first()).toBeAttached()
})

// 只检查标题与日期输入，不提交表单
test('Life Path 工具页渲染', async ({ page }) => {
  const response = await page.goto('/life-path-number')
  expect(response?.status()).toBe(200)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Life Path Number Calculator')
  await expect(page.getByLabel('Date of birth')).toBeVisible()
})

// 定价页只展示积分包（launch-v1-production 任务 1.3）
test('定价页渲染', async ({ page }) => {
  const response = await page.goto('/pricing')
  expect(response?.status()).toBe(200)
  await expect(page.getByRole('heading', { name: 'Pricing', exact: true })).toBeVisible()
  // 订阅上线后积分包区块标题为「Buy credits once」，未上线时为「Credit packs」
  await expect(
    page.getByRole('heading', { name: /^(Credit packs|Buy credits once)$/ }),
  ).toBeVisible()
})

test('存在的脚本缓存一年，不存在的脚本 404 且不缓存', async ({ request }) => {
  test.setTimeout(120_000)
  await expectStaticFileCaching(request)
})

test('随机邮箱注册后进入个人空间', async ({ page }) => {
  // hydration 重试 + 注册跳转 + 注销各自有独立等待，默认 30 秒总时长不够
  test.setTimeout(180_000)
  const sha = (process.env.APP_VERSION ?? process.env.GITHUB_SHA ?? 'local').slice(0, 12)
  const email = `smoke+${sha}-${randomUUID()}@example.com`
  // staging 使用真实 Turnstile 脚本和官方测试 key；不依赖本地桩、日志或邮件。
  const problems = collectProblems(page)
  await page.goto('/register')
  const form = page.getByRole('form', { name: 'Create an account' })
  await waitHydrated(page, form.getByLabel('Name'), problems)
  await form.getByLabel('Name').fill('Staging Smoke User')
  await form.getByLabel('Email').fill(email)
  await form.getByLabel('Password').fill('staging-smoke-password')
  // 不等 Turnstile 令牌就能点，页面最多替访客等 20 秒（TURNSTILE_WAIT_TIMEOUT_MS）；CI 中曾观察到令牌超过 20 秒才到达，
  // 因此先等令牌写进小组件的隐藏字段（超时仍失败），再点。
  const submit = form.getByRole('button', { name: 'Create account' })
  await expect(form.locator('input[name="cf-turnstile-response"]')).toHaveValue(/.+/, {
    timeout: 60_000,
  })
  await submit.click()
  // 发布后首个注册请求含冷启动与连接建立，注册→跳转首页可能超过默认 5 秒。
  // 注册后的去向是站点首页（不再直接进入空间），进入空间需要从页头账户入口或直接访问 /app。
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/?$/, { timeout: 20_000 })
  await page.goto('/app')
  await expect(page).toHaveURL(/\/app\/u-[a-z0-9]+\/?$/, { timeout: 20_000 })
  await expect(page.getByTestId('current-user')).toContainText(email)
  await expect(
    page.locator('#main').getByText(message('app_personal_workspace'), { exact: true }),
  ).toBeVisible()

  // 每次发布都会注册一个用户；走真实的注销流程删除，避免 staging 库中冒烟账号累积
  await page.goto('/account')
  await page
    .getByLabel(message('account_deletion_confirm_label').replace('{label}', 'DELETE'))
    .fill('DELETE')
  await page.getByRole('button', { name: message('account_deletion_submit_account') }).click()
  // 注销经多次跨区数据库往返，刚发布后可能超过默认 5 秒；失败时带出页面提示便于定位
  const alert = page.getByRole('alert')
  await Promise.race([
    page.waitForURL(/\/login(\?|$)/, { timeout: 30_000 }).catch(() => {}),
    alert.waitFor({ timeout: 30_000 }).catch(() => {}),
  ])
  if (await alert.isVisible())
    throw new Error(`Account deletion failed: ${await alert.textContent()}`)
  await expect(page).toHaveURL(/\/login(\?|$)/)
})

// 分享卡由独立的渲染 Worker 生成，web 经 SHARE_RENDERER 绑定调用（web-worker-slim 3.7）。
// 预览接口每次都现渲染、不读写存储；中文样例同时覆盖渲染 Worker 自带的中文字体。
test('分享卡经渲染 Worker 现渲染出 1200×630 PNG', async ({ request }) => {
  const response = await request.get('/api/dev/share-card-preview?variant=zh&mode=light', {
    timeout: 30_000,
  })
  expect(response.status()).toBe(200)
  expect(response.headers()['content-type']).toBe('image/png')
  const png = await response.body()
  // PNG 签名后紧跟 IHDR：宽高是第 16–23 字节的两个大端 32 位整数
  expect(png.subarray(1, 4).toString('latin1')).toBe('PNG')
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630])
})

// 登录由部署在数据库旁边的登录 Worker 处理，web 经 AUTH_NEAR_DB 绑定转过去（move-sign-in-near-database）。
// Server-Timing 的 auth 一项只在转过去时才有：漏绑时登录仍能用、只是变回跨洋慢速，靠这里发现。
test('登录接口由登录 Worker 处理', async ({ request }) => {
  // 发版后约 1 分钟边缘可能还由上一版应答，等到这一版
  await expect(async () => {
    const response = await request.get('/api/auth/ok')
    expect(response.status()).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(response.headers()['server-timing']).toMatch(/\bauth;dur=\d+/)
  }).toPass({ timeout: 90_000, intervals: [5_000] })
})
