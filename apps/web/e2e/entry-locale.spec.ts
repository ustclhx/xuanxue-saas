import { type BrowserContext, expect as baseExpect, type Page, test } from '@playwright/test'
import { newId } from '@xuanxue/shared'
import { hydrated, message, PASSWORD, simulateClientIp } from './fixtures.ts'
import { DUMMY_TURNSTILE_TOKEN, stubTurnstile } from './turnstile.ts'

// 从公开页整页进入登录、注册、找回密码、解锁登录、账户页与应用区，前后语言一致。来源策略只带域名（security-headers.ts），
// 服务端看不到来自哪一页，语言由地址自己带：公开页的语言前缀，应用区链接的 `lang` 参数（features/i18n/app-area-link.tsx）。
// 禁用脚本、新标签打开与直接打开都不经过站内跳转，各测一遍。

const expect = baseExpect.configure({ timeout: 30_000 })
const ENTRIES = [
  // other：浏览器里留着的另一种语言记录，不能盖过访客正在看的页面
  { site: 'east', prefix: '', locale: 'en', other: 'ko' },
  { site: 'east', prefix: '/zh-hant', locale: 'zh-Hant', other: 'ko' },
  { site: 'east', prefix: '/zh-hans', locale: 'zh-Hans', other: 'ko' },
  { site: 'east', prefix: '/ko', locale: 'ko', other: 'ja' },
  { site: 'east', prefix: '/ja', locale: 'ja', other: 'ko' },
  { site: 'west', prefix: '', locale: 'en', other: 'es' },
  { site: 'west', prefix: '/es', locale: 'es', other: 'en' },
] as const
const UNLOCK = 'FAKETOKEN0000000000AA'
const INVITATION = '01900000-0000-7000-8000-00000000fa4e'

function siteOrigin(baseURL: string | undefined, site: 'east' | 'west') {
  const url = new URL(baseURL ?? 'http://localhost:3000')
  url.hostname = `${site}.localhost`
  return url.origin
}
const cookie = (origin: string, value: string) => ({ name: 'PARAGLIDE_LOCALE', value, url: origin })
const lang = (page: Page, locale: string, step: string) =>
  expect(page.locator('html'), step).toHaveAttribute('lang', locale)
const link = (page: Page, path: string) =>
  page.locator(`a[href="${path}"], a[href^="${path}?"]`).filter({ visible: true }).first()

/** 新标签打开：修饰键点击，浏览器自己打开链接地址 */
async function newTab(context: BrowserContext, page: Page, path: string) {
  const opened = context.waitForEvent('page')
  await link(page, path).click({ modifiers: ['ControlOrMeta'] })
  const tab = await opened
  await tab.waitForLoadState('domcontentloaded')
  return tab
}

for (const { site, prefix, locale } of ENTRIES)
  test(`${site} ${locale}：未登录、禁用脚本，整页进各认证页语言不变`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(240_000)
    const origin = siteOrigin(baseURL, site)
    const context = await browser.newContext({ baseURL: origin, javaScriptEnabled: false })
    const page = await context.newPage()
    const from = async (start: string, path: string) => {
      await page.goto(start)
      await lang(page, locale, start)
      await link(page, path).click()
      await expect(page, `${start} → ${path}`).toHaveURL((url) => url.pathname === path)
      await lang(page, locale, `${start} → ${path}`)
    }
    const unlock = `${prefix}/login?redirect=${encodeURIComponent(`${prefix}/pricing?unlock=${UNLOCK}`)}`
    await from(`${prefix}/pricing`, `${prefix}/login`)
    await from(`${prefix}/pricing`, `${prefix}/register`)
    await from(unlock, `${prefix}/register`)
    await from(unlock, `${prefix}/forgot-password`)
    await from(`${prefix}/reset-password?token=${UNLOCK}`, `${prefix}/login`)
    await page.goto(`${prefix}/accept-invitation?id=${INVITATION}`)
    await expect(page).toHaveURL((url) => url.pathname === `${prefix}/login`)
    await lang(page, locale, '邀请页转登录页')
    // 直接输入应用区地址：没有来源、没有语言记录，进本站默认语言的登录页
    await page.goto('/account')
    await expect(page).toHaveURL(
      (url) => url.pathname === (site === 'east' ? '/zh-hant/login' : '/login'),
    )
    await context.close()
  })

for (const { site, prefix, locale } of ENTRIES)
  test(`${site} ${locale}：未登录，新标签与普通点击进登录页语言不变`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000)
    const context = await browser.newContext({ baseURL: siteOrigin(baseURL, site) })
    const page = await context.newPage()
    await page.goto(`${prefix}/pricing`)
    await hydrated(page)
    const tab = await newTab(context, page, `${prefix}/login`)
    await expect(tab).toHaveURL((url) => url.pathname === `${prefix}/login`)
    await lang(tab, locale, '新标签')
    await link(page, `${prefix}/login`).click()
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === `${prefix}/login` &&
        url.searchParams.get('redirect') === `${prefix}/pricing`,
    )
    await lang(page, locale, '普通点击')
    await context.close()
  })

for (const { site, prefix, locale, other } of ENTRIES)
  test(`${site} ${locale}：已登录、账号没设语言，整页进账户页与个人空间语言不变`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(240_000)
    const origin = siteOrigin(baseURL, site)
    const context = await browser.newContext({ baseURL: origin })
    const page = await context.newPage()
    await stubTurnstile(page)
    await simulateClientIp(page)
    await page.goto('/register')
    const status = await page.evaluate(
      async ({ email, password, token }) =>
        (
          await fetch('/api/auth/sign-up/email', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-turnstile-token': token },
            body: JSON.stringify({ name: 'Entry Locale', email, password }),
          })
        ).status,
      {
        email: `entry-locale-${newId()}@example.com`,
        password: PASSWORD,
        token: DUMMY_TURNSTILE_TOKEN,
      },
    )
    expect(status).toBe(200)
    const session = (await context.cookies()).filter(({ name }) => name.includes('session_'))

    for (const path of ['/account', '/app/']) {
      await context.addCookies([cookie(origin, other)])
      await page.goto(`${prefix}/pricing`)
      await hydrated(page)
      await page.locator(`header summary[title="${message('site_account_menu', locale)}"]`).click()
      const opened = context.waitForEvent('page')
      await page
        .locator(`header a[href^="${path}"]`)
        .first()
        .click({ modifiers: ['ControlOrMeta'] })
      const tab = await opened
      await expect(tab).toHaveURL((url) => url.pathname.startsWith(path))
      await lang(tab, locale, `新标签 ${path}`)
      await tab.close()
    }

    // 禁用脚本：失效邀请页上的「前往我的账户」
    const plain = await browser.newContext({ baseURL: origin, javaScriptEnabled: false })
    await plain.addCookies([...session, cookie(origin, other)])
    const still = await plain.newPage()
    await still.goto(`${prefix}/accept-invitation?id=${INVITATION}`)
    await lang(still, locale, '邀请页')
    await link(still, '/app').click()
    await expect(still).toHaveURL((url) => url.pathname.startsWith('/app/'))
    await lang(still, locale, '禁用脚本进个人空间')
    await plain.close()
    await context.close()
  })
