import {
  type Browser,
  type BrowserContext,
  expect as baseExpect,
  type Page,
  test,
} from '@playwright/test'
import { newId } from '@xuanxue/shared'
import templateConfig from '../../../template.config.ts'
import { adminMessage, fixtureDb, hydrated, PASSWORD, simulateClientIp } from './fixtures.ts'
import { DUMMY_TURNSTILE_TOKEN, stubTurnstile } from './turnstile.ts'

// 离开公开页之后语言不丢（应用区地址不带语言）：Google 登录回来、会话过期、授权状态丢失、邮件链接换浏览器打开、
// 后台退出。账号都没存语言；东方站各语言保持各自的语言，西方站照旧。

// vite dev 首次访问页面时才编译，冷启动可能超过默认 5 秒
const expect = baseExpect.configure({ timeout: 30_000 })
const BUY = '/app?buy=reading_single'
const ENTRIES = [
  { site: 'east', prefix: '', locale: 'en' },
  { site: 'east', prefix: '/zh-hant', locale: 'zh-Hant' },
  { site: 'east', prefix: '/zh-hans', locale: 'zh-Hans' },
  { site: 'east', prefix: '/ko', locale: 'ko' },
  { site: 'east', prefix: '/ja', locale: 'ja' },
  { site: 'west', prefix: '', locale: 'en' },
] as const

function siteOrigin(baseURL: string | undefined, site: 'east' | 'west') {
  const url = new URL(baseURL ?? 'http://localhost:3000')
  url.hostname = `${site}.localhost`
  return url.origin
}

async function open(browser: Browser, origin: string) {
  const context = await browser.newContext({ baseURL: origin, locale: 'ko-KR' })
  const page = await context.newPage()
  await stubTurnstile(page)
  await simulateClientIp(page)
  return { context, page }
}

/** 注册后取出会话 Cookie，再清空浏览器：回到「没登录、没有语言记录」的状态 */
async function account(context: BrowserContext, page: Page) {
  const email = `locale-continuity-${newId()}@example.com`
  await page.goto('/register')
  const status = await page.evaluate(
    async ({ email, password, token }) =>
      (
        await fetch('/api/auth/sign-up/email', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-turnstile-token': token },
          body: JSON.stringify({ name: 'Locale Continuity', email, password }),
        })
      ).status,
    { email, password: PASSWORD, token: DUMMY_TURNSTILE_TOKEN },
  )
  expect(status).toBe(200)
  const session = (await context.cookies()).filter((cookie) => cookie.name.includes('session_'))
  expect(session.length).toBeGreaterThan(0)
  await context.clearCookies()
  return { email, session }
}

/** 登录页上的第三方登录按钮：各语言文字不同，按钮里有 Google 标识（唯一带 svg 的表单外按钮） */
const googleButton = (page: Page) =>
  page.locator('main button:has(svg)').filter({ hasText: 'Google' })

for (const { site, prefix, locale } of ENTRIES)
  test(`${site} ${locale}：Google 登录后直接回到购买页，语言不变`, async ({ browser, baseURL }) => {
    test.skip(!templateConfig.auth.oauth.includes('google'), 'auth.oauth 未包含 google')
    test.setTimeout(120_000)
    const origin = siteOrigin(baseURL, site)
    const { context, page } = await open(browser, origin)
    const { session } = await account(context, page)
    let callbackURL = ''
    await page.route('**/api/auth/sign-in/social', async (route) => {
      callbackURL = route.request().postDataJSON().callbackURL
      await route.fulfill({ json: { url: 'https://accounts.google.com/o/oauth2', redirect: true } })
    })
    // 模拟授权：在 Google 页面上写入会话，再像真实回调那样从站外回到登录页传的地址（没有本站来源页）
    await page.route('https://accounts.google.com/**', async (route) => {
      await context.addCookies(session)
      await route.fulfill({
        contentType: 'text/html',
        body: `<meta name="referrer" content="no-referrer"><script>location.replace(${JSON.stringify(origin + callbackURL)})</script>`,
      })
    })
    await page.goto(`${prefix}/login?redirect=${encodeURIComponent(BUY)}`)
    await googleButton(page).click()
    await page.waitForURL((url) => url.origin === origin && url.pathname.startsWith('/app'))
    expect(callbackURL).toBe(BUY)
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    await context.close()
  })

for (const { site, prefix, locale } of ENTRIES)
  test(`${site} ${locale}：登录过，会话过期后直接打开应用区，进同语言登录页`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000)
    const origin = siteOrigin(baseURL, site)
    const { context, page } = await open(browser, origin)
    const { email } = await account(context, page)
    await page.goto(`${prefix}/login`)
    await page.locator('main form input[type="email"]').fill(email)
    await page.locator('main form input[type="password"]').fill(PASSWORD)
    await page.locator('main form button[type="submit"]').click()
    await expect(page).not.toHaveURL(/\/login/)
    await context.clearCookies({ name: /session_/ })
    // 新标签页直接输入地址：没有来源页
    const next = await context.newPage()
    await next.goto('/app')
    await expect(next).toHaveURL(`${origin}${prefix}/login`)
    await expect(next.locator('html')).toHaveAttribute('lang', locale)
    await context.close()
  })

for (const { site, prefix, locale } of ENTRIES)
  test(`${site} ${locale}：Google 授权状态丢失，回到同语言登录页并提示`, async ({
    browser,
    baseURL,
  }) => {
    test.skip(!templateConfig.auth.oauth.includes('google'), 'auth.oauth 未包含 google')
    const origin = siteOrigin(baseURL, site)
    const { context, page } = await open(browser, origin)
    await page.route('https://accounts.google.com/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>google</title>' }),
    )
    await page.goto(`${prefix}/login`)
    await googleButton(page).click()
    await page.waitForURL('https://accounts.google.com/**')
    await page.goto(`${origin}/api/auth/callback/google?code=x&state=expired`)
    await expect(page).toHaveURL(
      (url) => url.origin === origin && url.pathname === `${prefix}/login`,
    )
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    await expect(page.getByRole('alert').first()).toBeVisible()
    await context.close()
  })

test('邮件里的应用区链接换浏览器打开：登录页与应用区都是链接的语言', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000)
  const origin = siteOrigin(baseURL, 'east')
  const { context, page } = await open(browser, origin)
  const { email, session } = await account(context, page)
  for (const [locale, prefix] of [
    ['en', ''],
    ['ko', '/ko'],
  ] as const) {
    await context.clearCookies()
    const report = `/app/u-1/readings/r-1?lang=${locale}`
    await page.goto(`${report}#section-2`)
    await expect(page).toHaveURL(
      (url) => url.pathname === `${prefix}/login` && url.searchParams.get('redirect') === report,
    )
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    await page.locator('main form input[type="email"]').fill(email)
    await page.locator('main form input[type="password"]').fill(PASSWORD)
    await page.locator('main form button[type="submit"]').click()
    // 登录后回到邮件里的同一份报告地址，片段也接回来
    await expect(page).toHaveURL(
      (url) => `${url.pathname}${url.search}` === report && url.hash === '#section-2',
    )
    await context.clearCookies()
    await context.addCookies(session)
    await page.goto(`/app?lang=${locale}`)
    await expect(page).toHaveURL(/\/app\/u-/)
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    // 之后不带参数打开仍是这个语言
    await page.goto('/app')
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
  }
  await context.close()
})

test('打开报告的某一节：Google 登录（失败重试、从注册页登录）与登录邮件都带着片段', async ({
  browser,
  baseURL,
}) => {
  test.skip(!templateConfig.auth.oauth.includes('google'), 'auth.oauth 未包含 google')
  test.setTimeout(120_000)
  const origin = siteOrigin(baseURL, 'east')
  const { context, page } = await open(browser, origin)
  const { session } = await account(context, page)
  const hydration: string[] = []
  page.on('console', (item) => {
    if (/hydrat/i.test(item.text())) hydration.push(item.text())
  })
  const report = '/app/u-1/readings/r-1?tab=a'
  const target = `${report}#section-2`
  const onAuthPage = (name: string) => (url: URL) =>
    url.pathname === `/ko/${name}` &&
    url.searchParams.get('redirect') === report &&
    url.hash === '#section-2'

  // 邮箱密码登录时交给服务端、写进验证邮件的回跳地址：语言参数在片段前面
  let emailCallback = ''
  await page.route('**/api/auth/sign-in/email', async (route) => {
    emailCallback = route.request().postDataJSON().callbackURL
    await route.fulfill({ status: 403, json: { code: 'EMAIL_NOT_VERIFIED' } })
  })
  await context.addCookies([{ name: 'PARAGLIDE_LOCALE', value: 'ko', url: origin }])
  await page.goto(target)
  await expect(page).toHaveURL(onAuthPage('login'))
  await page.locator('main form input[type="email"]').fill('fragment@example.com')
  await page.locator('main form input[type="password"]').fill(PASSWORD)
  await page.locator('main form button[type="submit"]').click()
  await expect.poll(() => emailCallback).toBe(`${report}&lang=ko#section-2`)

  // 由真实的授权接口生成 state；用户在 Google 上取消后，真实回调带错误回到登录页
  let callback = ''
  await page.route('https://accounts.google.com/**', async (route) => {
    const state = new URL(route.request().url()).searchParams.get('state')
    await route.fulfill({
      contentType: 'text/html',
      body: `<script>location.replace(${JSON.stringify(`${origin}/api/auth/callback/google?error=access_denied&state=${state}`)})</script>`,
    })
  })
  await googleButton(page).click()
  await expect(page).toHaveURL(
    (url) => onAuthPage('login')(url) && url.searchParams.get('error') === 'access_denied',
  )

  // 转到注册页再用 Google 登录，授权成功后回到报告的同一节
  await hydrated(page)
  await page.locator('main a[href*="/register"]').click()
  await expect(page).toHaveURL(onAuthPage('register'))
  // 地址先变、页面后换：等注册页自己的姓名框出现，再操作它的语言菜单
  await expect(page.locator('main input[autocomplete="name"]')).toBeVisible()
  // 在注册页换成英文再换回来，仍带着回跳地址与片段
  for (const [lang, path] of [
    ['en', '/register'],
    ['ko', '/ko/register'],
  ] as const) {
    await hydrated(page)
    await page.locator('main details summary').first().click()
    await page.locator(`main details a[hreflang="${lang}"]`).click()
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === path &&
        url.searchParams.get('redirect') === report &&
        url.hash === '#section-2',
    )
  }
  await page.unroute('https://accounts.google.com/**')
  await page.route('**/api/auth/sign-in/social', async (route) => {
    callback = route.request().postDataJSON().callbackURL
    await route.continue()
  })
  await page.route('https://accounts.google.com/**', async (route) => {
    await context.addCookies(session)
    await route.fulfill({
      contentType: 'text/html',
      body: `<script>location.replace(${JSON.stringify(origin + callback)})</script>`,
    })
  })
  await googleButton(page).click()
  await expect(page).toHaveURL(`${origin}${target}`)
  expect(hydration).toEqual([])
  await context.close()
})

for (const { site, admin, cookie, login } of [
  // 后台界面语言（中文、英文）都不当成前台语言：没有前台语言记录时回到本站回退语言
  { site: 'east', admin: 'zh', cookie: null, login: '/zh-hant/login' },
  { site: 'east', admin: 'en', cookie: null, login: '/zh-hant/login' },
  { site: 'east', admin: 'zh', cookie: 'ko', login: '/ko/login' },
  { site: 'east', admin: 'zh', cookie: 'en', login: '/login' },
  { site: 'west', admin: 'zh', cookie: null, login: '/login' },
] as const)
  test(`${site} 后台（${admin}）退出：前台语言记录 ${cookie ?? '无'} → ${login}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000)
    const origin = siteOrigin(baseURL, site)
    const { context, page } = await open(browser, origin)
    const { email, session } = await account(context, page)
    const sql = fixtureDb()
    await sql`update "user" set role = 'admin' where email = ${email}`
    await sql.end()
    await context.addCookies([
      ...session,
      { name: 'admin_locale', value: admin, url: origin },
      ...(cookie ? [{ name: 'PARAGLIDE_LOCALE', value: cookie, url: origin }] : []),
    ])
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto('/admin')
    const signOut = page
      .getByRole('button', { name: adminMessage('admin_sign_out', admin) })
      .first()
    await expect(signOut).toBeEnabled()
    // 在后台里点到别的页面再退出：后台发出的请求带着后台界面语言
    await page.locator('aside a[href^="/admin/"]').first().click()
    await expect(page).toHaveURL(/\/admin\/.+/)
    await signOut.click()
    await expect(page).toHaveURL(`${origin}${login}`)
    await context.close()
  })
