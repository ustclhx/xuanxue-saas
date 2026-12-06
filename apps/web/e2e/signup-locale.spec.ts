import { expect, type Page, test } from '@playwright/test'
import { newId } from '@xuanxue/shared'
import { emailCode, fixtureDb, PASSWORD, simulateClientIp } from './fixtures.ts'
import { DUMMY_TURNSTILE_TOKEN, stubTurnstile } from './turnstile.ts'

// 注册后第一次进入应用区就用注册入口的语言（应用区按账号语言显示，账号没有语言时东方站落到繁中）。
// 东方站英文只有落地页，没有英文认证页与英文应用区，不在此列。
const siteOrigin = (baseURL: string | undefined, site: 'east' | 'west') => {
  const url = new URL(baseURL ?? 'http://localhost:3000')
  if (site === 'east') url.hostname = 'east.localhost'
  return url.origin
}

const accountLocale = async (email: string) => {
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

async function expectAppLocale(page: Page, origin: string, locale: string) {
  await page.goto(`${origin}/app`)
  await expect(page).toHaveURL(/\/app\/u-[a-z0-9]+\/?$/)
  await expect(page.locator('html')).toHaveAttribute('lang', locale)
}

const REGISTER = [
  { site: 'east', path: '/ja/register', locale: 'ja' },
  { site: 'east', path: '/ko/register', locale: 'ko' },
  { site: 'east', path: '/zh-hans/register', locale: 'zh-Hans' },
  { site: 'east', path: '/zh-hant/register', locale: 'zh-Hant' },
  { site: 'west', path: '/es/register', locale: 'es' },
  { site: 'west', path: '/register', locale: 'en' },
] as const

for (const item of REGISTER)
  test(`在 ${item.site} ${item.path} 注册后，应用区第一次就用 ${item.locale}`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(90_000)
    await simulateClientIp(page)
    await stubTurnstile(page)
    const origin = siteOrigin(baseURL, item.site)
    const email = `signup-locale-${newId()}@example.com`
    await page.goto(`${origin}${item.path}`)
    await expect(page.locator('html')).toHaveAttribute('lang', item.locale)
    const form = page.locator('form').filter({ has: page.locator('input[type="password"]') })
    await form.locator('input[autocomplete="name"]').fill('Signup Locale')
    await form.locator('input[type="email"]').fill(email)
    await form.locator('input[type="password"]').fill(PASSWORD)
    const response = page.waitForResponse(
      (res) => res.request().method() === 'POST' && res.url().endsWith('/api/auth/sign-up/email'),
    )
    await form.locator('button[type="submit"]').click()
    expect((await response).status()).toBe(200)
    expect(await accountLocale(email)).toBe(item.locale)
    await expectAppLocale(page, origin, item.locale)
  })

// 验证码登录的新邮箱也是注册：从登录页发起，同样记下登录页的语言
test('在东方站 /ko/login 用验证码注册后，应用区第一次就用 ko', async ({ page, baseURL }) => {
  test.setTimeout(90_000)
  await simulateClientIp(page)
  const origin = siteOrigin(baseURL, 'east')
  const email = `signup-locale-otp-${newId()}@example.com`
  await page.goto(`${origin}/ko/login`)
  const post = (path: string, body: Record<string, string>) =>
    page.evaluate(
      async ({ path, body, token }) =>
        (
          await fetch(path, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-turnstile-token': token },
            body: JSON.stringify(body),
          })
        ).status,
      { path, body, token: DUMMY_TURNSTILE_TOKEN },
    )
  expect(await post('/api/auth/email-otp/send-verification-otp', { email, type: 'sign-in' })).toBe(
    200,
  )
  const otp = await emailCode(email)
  expect(await post('/api/auth/sign-in/email-otp', { email, otp })).toBe(200)
  expect(await accountLocale(email)).toBe('ko')
  await expectAppLocale(page, origin, 'ko')
})

// 注册请求自带的语言与入口推断走同一个本站校验：东方站带 es 不写入，改按入口页语言
test('东方站 /ja/register 注册时自带 locale=es：不存西语，按入口记成 ja', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000)
  await simulateClientIp(page)
  const origin = siteOrigin(baseURL, 'east')
  const email = `signup-locale-explicit-${newId()}@example.com`
  await page.goto(`${origin}/ja/register`)
  const status = await page.evaluate(
    async ({ email, password, token }) =>
      (
        await fetch('/api/auth/sign-up/email', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-turnstile-token': token },
          body: JSON.stringify({ name: 'Signup Locale', email, password, locale: 'es' }),
        })
      ).status,
    { email, password: PASSWORD, token: DUMMY_TURNSTILE_TOKEN },
  )
  expect(status).toBe(200)
  expect(await accountLocale(email)).toBe('ja')
  await expectAppLocale(page, origin, 'ja')
})

// 之后在账户设置里改的语言照常生效，注册时记下的语言不会再改回去
test('注册语言之后可在账户设置中改掉', async ({ page, baseURL }) => {
  test.setTimeout(90_000)
  await simulateClientIp(page)
  const origin = siteOrigin(baseURL, 'east')
  const email = `signup-locale-change-${newId()}@example.com`
  await page.goto(`${origin}/ja/register`)
  const status = await page.evaluate(
    async ({ email, password, token }) =>
      (
        await fetch('/api/auth/sign-up/email', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-turnstile-token': token },
          body: JSON.stringify({ name: 'Signup Locale', email, password }),
        })
      ).status,
    { email, password: PASSWORD, token: DUMMY_TURNSTILE_TOKEN },
  )
  expect(status).toBe(200)
  await expectAppLocale(page, origin, 'ja')
  const updated = await page.evaluate(
    async () =>
      (
        await fetch('/api/auth/update-user', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ locale: 'ko' }),
        })
      ).status,
  )
  expect(updated).toBe(200)
  await expectAppLocale(page, origin, 'ko')
})
