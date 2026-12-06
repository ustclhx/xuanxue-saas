import { expect, type Page, test } from '@playwright/test'
import { newId } from '@xuanxue/shared'
import { fixtureDb, PASSWORD, simulateClientIp } from './fixtures.ts'
import { DUMMY_TURNSTILE_TOKEN } from './turnstile.ts'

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
          ? '/'
          : '/es'
    const otherLocale = { '/ja': 'ja', '/ko': 'ko', '/': 'en', '/es': 'es' }[other]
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
