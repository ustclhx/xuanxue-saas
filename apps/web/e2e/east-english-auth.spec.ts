import { type Browser, expect as baseExpect, type Page, test } from '@playwright/test'
import { newId } from '@xuanxue/shared'
import templateConfig from '../../../template.config.ts'
import { withEntryLocale } from '../src/features/i18n/entry-locale.ts'
import { emailLink, message, PASSWORD, simulateClientIp } from './fixtures.ts'
import { DUMMY_TURNSTILE_TOKEN, stubTurnstile } from './turnstile.ts'

// 东方站英文访客的登录全程：带购买、解锁回跳的登录回到原来要去的页面且为英文；Google 取消或失败回到同一个英文
// 登录页；验证邮箱与重设密码的邮件链接落在发起时的语言（无前缀是英文，其他语言带前缀，不掉到英文页）。

// vite dev 首次访问页面时才编译，冷启动可能超过默认 5 秒
const expect = baseExpect.configure({ timeout: 30_000 })

function eastOrigin(baseURL: string | undefined) {
  const url = new URL(baseURL ?? 'http://localhost:3000')
  url.hostname = 'east.localhost'
  return url.origin
}

async function eastPage(browser: Browser, origin: string) {
  const context = await browser.newContext({ baseURL: origin, locale: 'ko-KR' })
  const page = await context.newPage()
  await stubTurnstile(page)
  await simulateClientIp(page)
  return { context, page }
}

/** 在当前页面内调用注册接口 */
async function signUp(page: Page) {
  const email = `east-english-${newId()}@example.com`
  const status = await page.evaluate(
    async ({ email, password, token }) =>
      (
        await fetch('/api/auth/sign-up/email', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-turnstile-token': token },
          body: JSON.stringify({ name: 'East English', email, password }),
        })
      ).status,
    { email, password: PASSWORD, token: DUMMY_TURNSTILE_TOKEN },
  )
  expect(status).toBe(200)
  return email
}

async function expectEastEnglish(page: Page) {
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.locator('html')).toHaveAttribute('data-site', 'east')
  await expect(page).not.toHaveTitle(/Arcanumber/)
}

for (const [name, entry, login, destination] of [
  [
    '购买回跳',
    '/app?buy=reading_single&returnTo=%2Fbazi-calculator',
    /\/login\?redirect=%2Fapp%3Fbuy%3Dreading_single/,
    /\/app(?:[/?]|$)/,
  ],
  [
    '解锁回跳',
    '/login?redirect=%2Fbazi-calculator%3Funlock%3D1',
    /\/login\?redirect=%2Fbazi-calculator/,
    /\/bazi-calculator(?:\?|$)/,
  ],
] as const)
  test(`${name}：英文登录页登录后回到原页面，全程英文`, async ({ browser, baseURL }) => {
    test.setTimeout(150_000)
    const origin = eastOrigin(baseURL)
    const { context, page } = await eastPage(browser, origin)
    await page.goto('/pricing')
    await expectEastEnglish(page)
    const email = await signUp(page)
    await context.clearCookies()

    // 购买入口是英文定价页上的链接，自带页面语言；登录页地址本身不带语言，英文页无前缀
    await page.goto(entry.startsWith('/app') ? withEntryLocale(entry, 'en') : entry)
    await expect(page).toHaveURL(login)
    await expectEastEnglish(page)
    const form = page.getByRole('form', { name: message('auth_sign_in_with_password') })
    await form.getByLabel(message('auth_email'), { exact: true }).fill(email)
    await form.getByLabel(message('auth_password'), { exact: true }).fill(PASSWORD)
    await form.getByRole('button', { name: message('auth_sign_in'), exact: true }).click()
    await expect(page).not.toHaveURL(/\/login/)
    await expect(page).toHaveURL(destination)
    expect(new URL(page.url()).origin).toBe(origin)
    await expectEastEnglish(page)
    await context.close()
  })

test('Google 取消：回到同一个英文登录页，保留回跳地址', async ({ browser, baseURL }) => {
  test.skip(!templateConfig.auth.oauth.includes('google'), 'auth.oauth 未包含 google')
  const origin = eastOrigin(baseURL)
  const { context, page } = await eastPage(browser, origin)
  // 不去真的 Google：拦下授权地址，按 Google 取消时的做法带 error 与原 state 回到本站回调
  let state = ''
  await page.route('https://accounts.google.com/**', async (route) => {
    state = new URL(route.request().url()).searchParams.get('state') ?? ''
    await route.fulfill({ contentType: 'text/html', body: '<title>google</title>' })
  })
  await page.goto('/login?redirect=%2Fbazi-calculator')
  await page.getByRole('button', { name: message('auth_continue_with_google') }).click()
  await page.waitForURL('https://accounts.google.com/**')
  expect(state).not.toBe('')
  await page.goto(
    `${origin}/api/auth/callback/google?error=access_denied&state=${encodeURIComponent(state)}`,
  )
  await expect(page).toHaveURL(/\/login\?redirect=%2Fbazi-calculator&error=access_denied/)
  expect(new URL(page.url()).origin).toBe(origin)
  await expectEastEnglish(page)
  await expect(page.getByRole('alert').first()).toBeVisible()
  await context.close()
})

for (const { prefix, locale } of [
  { prefix: '', locale: 'en' },
  { prefix: '/zh-hant', locale: 'zh-Hant' },
  { prefix: '/ko', locale: 'ko' },
])
  test(`${locale}：验证邮箱与重设密码的邮件链接落在同一语言`, async ({ browser, baseURL }) => {
    test.setTimeout(150_000)
    const origin = eastOrigin(baseURL)
    const { context, page } = await eastPage(browser, origin)
    const email = `east-links-${newId()}@example.com`
    await page.goto(`${prefix}/register`)
    const register = page.locator('main form')
    await register.locator('input[name="name"]').fill('East Links')
    await register.locator('input[type="email"]').fill(email)
    await register.locator('input[type="password"]').fill(PASSWORD)
    const signedUp = page.waitForRequest('**/api/auth/sign-up/email')
    await register.locator('button[type="submit"]').click()
    const { callbackURL } = (await signedUp).postDataJSON() as { callbackURL: string }
    await expect(page).not.toHaveURL(/\/register/)
    // 未开启「注册必须验证邮箱」时注册不发信：用注册页提交的同一回跳地址请求一封验证邮件
    const status = await page.evaluate(
      async ({ email, callbackURL, token }) =>
        (
          await fetch('/api/auth/send-verification-email', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-turnstile-token': token },
            body: JSON.stringify({ email, callbackURL }),
          })
        ).status,
      { email, callbackURL, token: DUMMY_TURNSTILE_TOKEN },
    )
    expect(status).toBe(200)
    const verify = await emailLink(email)
    expect(new URL(verify).origin).toBe(origin)
    await page.goto(verify)
    await expect(page).toHaveURL(`${origin}${prefix}/verify-email`)
    await expect(page.locator('html')).toHaveAttribute('lang', locale)

    await context.clearCookies()
    await page.goto(`${prefix}/forgot-password`)
    const forgot = page.locator('main form')
    await forgot.locator('input[type="email"]').fill(email)
    await forgot.locator('button[type="submit"]').click()
    await expect(page.getByRole('status').first()).toContainText(email)
    const reset = await emailLink(email, 'reset-password')
    expect(new URL(reset).origin).toBe(origin)
    await page.goto(reset)
    await expect(page).toHaveURL(new RegExp(`^${origin}${prefix}/reset-password\\?token=`))
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    await context.close()
  })
