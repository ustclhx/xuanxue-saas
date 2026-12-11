import { expect, type Page, test } from '@playwright/test'
import { newId } from '@xuanxue/shared'
import { fixtureDb, message, PASSWORD, simulateClientIp } from './fixtures.ts'
import { DUMMY_TURNSTILE_TOKEN, stubTurnstile } from './turnstile.ts'

// 账号没设语言时，应用区按访客进来的站点语言显示（不再一律繁中）；账号设了语言照旧以账号为准。
const siteOrigin = (baseURL: string | undefined, site: 'east' | 'west') => {
  const url = new URL(baseURL ?? 'http://localhost:3000')
  if (site === 'east') url.hostname = 'east.localhost'
  return url.origin
}

/** 在当前页面内注册（会话 Cookie 写进浏览器），不经注册页的语言处理 */
async function signUp(page: Page) {
  const email = `app-locale-${newId()}@example.com`
  const status = await page.evaluate(
    async ({ email, password, token }) =>
      (
        await fetch('/api/auth/sign-up/email', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-turnstile-token': token },
          body: JSON.stringify({ name: 'App Locale', email, password }),
        })
      ).status,
    { email, password: PASSWORD, token: DUMMY_TURNSTILE_TOKEN },
  )
  expect(status).toBe(200)
  return email
}

async function accountLocale(email: string) {
  const sql = fixtureDb()
  try {
    const [row] = await sql<
      { locale: string | null }[]
    >`select locale from "user" where email = ${email}`
    return row?.locale
  } finally {
    await sql.end()
  }
}

async function clientNavigate(page: Page, href: string) {
  await page.waitForFunction(() => '__TSR_ROUTER__' in window, undefined, { timeout: 60_000 })
  await page.evaluate((target) => {
    const router = (
      window as unknown as { __TSR_ROUTER__: { navigate(o: { href: string }): Promise<void> } }
    ).__TSR_ROUTER__
    void router.navigate({ href: target })
  }, href)
}

const ENTRIES = [
  { site: 'east', home: '/ja', locale: 'ja' },
  { site: 'east', home: '/ko', locale: 'ko' },
  { site: 'east', home: '/zh-hans', locale: 'zh-Hans' },
  { site: 'east', home: '/zh-hant', locale: 'zh-Hant' },
  // 东方站英文首页（无前缀）进应用区：英文
  { site: 'east', home: '/', locale: 'en' },
  { site: 'west', home: '/es', locale: 'es' },
  { site: 'west', home: '/', locale: 'en' },
] as const

for (const item of ENTRIES)
  test(`账号没设语言：从 ${item.site} ${item.home} 进应用区显示 ${item.locale}`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(120_000)
    await simulateClientIp(page)
    const origin = siteOrigin(baseURL, item.site)
    await page.goto(`${origin}${item.home}`, { waitUntil: 'networkidle' })
    const email = await signUp(page)
    expect(await accountLocale(email)).toBeNull()
    // 页内跳转（页头账户菜单的空间链接同样是客户端跳转）
    await clientNavigate(page, '/app')
    await page.waitForURL(/\/app\/u-[a-z0-9]+\/?$/, { timeout: 30_000 })
    await expect(page.locator('html')).toHaveAttribute('lang', item.locale)
    // 之后整页打开应用区仍是同一语言
    await page.goto(`${origin}/app`)
    await expect(page.locator('html')).toHaveAttribute('lang', item.locale)
    // 从别的入口整页进入：按来源页的语言
    const other =
      item.site === 'east'
        ? item.locale === 'ko'
          ? '/ja'
          : '/ko'
        : item.locale === 'es'
          ? '/en/pricing'
          : '/es'
    const otherLocale = { '/ja': 'ja', '/ko': 'ko', '/en/pricing': 'en', '/es': 'es' }[other]
    await page.goto(`${origin}/app`, { referer: `${origin}${other}` })
    await expect(page.locator('html')).toHaveAttribute('lang', otherLocale ?? '')
  })

test('账号设了语言：从别的语言入口进应用区仍按账号语言', async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  await simulateClientIp(page)
  const origin = siteOrigin(baseURL, 'east')
  await page.goto(`${origin}/ja`, { waitUntil: 'networkidle' })
  const email = await signUp(page)
  const sql = fixtureDb()
  try {
    await sql`update "user" set locale = 'ko' where email = ${email}`
  } finally {
    await sql.end()
  }
  await clientNavigate(page, '/app')
  await page.waitForURL(/\/app\/u-[a-z0-9]+\/?$/, { timeout: 30_000 })
  await expect(page.locator('html')).toHaveAttribute('lang', 'ko')
  await page.goto(`${origin}/app`, { referer: `${origin}/zh-hans` })
  await expect(page.locator('html')).toHaveAttribute('lang', 'ko')
})

// 第 1 轮审查：来源页的语言前缀本站不支持时跳过，继续用有效的语言 Cookie
test('西方站账号没设语言：来源页没有本站语言前缀时仍按西语 Cookie 显示', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000)
  await simulateClientIp(page)
  const origin = siteOrigin(baseURL, 'west')
  await page.goto(`${origin}/es`, { waitUntil: 'networkidle' })
  await signUp(page)
  await page.goto(`${origin}/app`, { referer: `${origin}/es` })
  await expect(page.locator('html')).toHaveAttribute('lang', 'es')
  // 来源页没有本站语言前缀（不认识的前缀、无前缀英文页）时跳过，按西语 Cookie
  for (const path of [
    '/fr/pricing',
    '/fil/pricing',
    '/zh-hant-hk/pricing',
    '/f%72/pricing',
    '/pricing',
  ]) {
    await page.goto(`${origin}/account`, { referer: `${origin}${path}` })
    await expect(page.locator('html'), path).toHaveAttribute('lang', 'es')
  }
  const cookies = await page.context().cookies(origin)
  expect(cookies.find((cookie) => cookie.name === 'PARAGLIDE_LOCALE')?.value).toBe('es')
})

// 未登录时照旧：外站语言 Cookie 更正为本站默认语言，入口语言不参与
test('未登录进应用区：外站语言 Cookie 仍更正为本站默认语言', async ({ page, baseURL }) => {
  // 用登记的西方站本地主机（未登记的 localhost 不限制站点语言；接口请求上下文不解析 *.localhost，用页面打开）
  const url = new URL(baseURL ?? 'http://localhost:3000')
  url.hostname = 'west.localhost'
  const origin = url.origin
  await page.context().addCookies([{ name: 'PARAGLIDE_LOCALE', value: 'ja', url: origin }])
  await page.goto(`${origin}/app`, { referer: `${origin}/es` })
  await expect(page).toHaveURL(/\/es\/login/)
  const cookies = await page.context().cookies(origin)
  expect(cookies.find((cookie) => cookie.name === 'PARAGLIDE_LOCALE')?.value).toBe('en')
})

// 东方站英文访客：英文首页点「Sign in」→ 东方站英文登录页（Ganjiday、不跳繁中）→ 登录回到原页面 → 应用区英文
test('东方站英文首页登录：英文登录页、东方站品牌，登录后回到首页，应用区英文', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000)
  await stubTurnstile(page)
  await simulateClientIp(page)
  const origin = siteOrigin(baseURL, 'east')
  await page.goto(`${origin}/`, { waitUntil: 'networkidle' })
  const email = await signUp(page)
  await page.context().clearCookies()
  await page.goto(`${origin}/`, { waitUntil: 'networkidle' })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page
    .getByRole('banner')
    .getByRole('link', { name: message('marketing_nav_sign_in') })
    .click()
  await page.waitForURL(`${origin}/login?redirect=%2F`)
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page).toHaveTitle(/Ganjiday/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(message('auth_sign_in'))
  await expect(page.locator('main > a').first()).toHaveText('Ganjiday')
  await expect(page.locator('body')).not.toContainText('Arcanumber')
  const form = page.getByRole('form', { name: message('auth_sign_in_with_password') })
  await form.getByLabel(message('auth_email'), { exact: true }).fill(email)
  await form.getByLabel(message('auth_password'), { exact: true }).fill(PASSWORD)
  await form.getByRole('button', { name: message('auth_sign_in'), exact: true }).click()
  await page.waitForURL(`${origin}/`, { timeout: 30_000 })
  await clientNavigate(page, '/app')
  await page.waitForURL(/\/app\/u-[a-z0-9]+\/?$/, { timeout: 30_000 })
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  expect(await accountLocale(email)).toBeNull()
})
