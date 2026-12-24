import { type BrowserContext, expect as baseExpect, type Page, test } from '@playwright/test'
import { newId } from '@xuanxue/shared'
import templateConfig from '../../../template.config.ts'
import { fixtureDb, hydrated, message, PASSWORD, simulateClientIp } from './fixtures.ts'
import { DUMMY_TURNSTILE_TOKEN, stubTurnstile } from './turnstile.ts'

// 帐户页开着时会话失效或账号被封禁，再点写入按钮：
// - 删号、领取注册积分（直接调用 server function）：会话失效转到本页语言的登录页，登录后回到帐户页；封禁留在本页提示；
// - 发验证邮件（Better Auth 接口，浏览器没有人机验证令牌）：分别提示会话失效与封禁，不是人机验证失败或笼统的重试。
// 提示与登录页都用帐户页打开时的语言，不随另一标签页改掉的语言 Cookie 变。

// vite dev 首次访问页面时才编译，冷启动可能超过默认 5 秒
const expect = baseExpect.configure({ timeout: 30_000 })

const CASES = [
  { site: 'west', page: 'es', other: 'en', login: '/es/login' },
  { site: 'west', page: 'en', other: 'es', login: '/login' },
  { site: 'east', page: 'ko', other: 'zh-Hant', login: '/ko/login' },
  { site: 'east', page: 'en', other: 'zh-Hans', login: '/login' },
] as const

async function signUp(page: Page) {
  const email = `session-end-${newId()}@example.com`
  const status = await page.evaluate(
    async ({ email, password, token }) =>
      (
        await fetch('/api/auth/sign-up/email', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-turnstile-token': token },
          body: JSON.stringify({ name: 'Session End', email, password }),
        })
      ).status,
    { email, password: PASSWORD, token: DUMMY_TURNSTILE_TOKEN },
  )
  expect(status).toBe(200)
  return email
}

const bonus = templateConfig.credits.enabled && templateConfig.billing.signupBonusCredits > 0

for (const item of CASES)
  test(`${item.site} ${item.page}：帐户页写入时会话失效转登录页、封禁留在本页，都用本页语言`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(180_000)
    const origin = new URL(baseURL ?? 'http://localhost:3000')
    if (item.site === 'east') origin.hostname = 'east.localhost'
    const context = await browser.newContext({ baseURL: origin.origin, locale: 'en-US' })
    const sql = fixtureDb()
    const text = (key: string) => message(key, item.page)
    const language = (target: BrowserContext, value: string) =>
      target.addCookies([{ name: 'PARAGLIDE_LOCALE', value, url: origin.origin }])
    /** 按本页语言打开帐户页，随后另一标签页把共用的语言 Cookie 改掉 */
    const openAccount = async () => {
      await language(context, item.page)
      await page.goto('/account')
      await hydrated(page)
      await expect(
        page.getByRole('heading', { name: text('account_deletion_heading_account'), exact: true }),
      ).toBeVisible()
      // 帐户区块水合后才记下本页语言，可能晚于根布局的水合标记；等输入框可用再改 Cookie
      await expect(deletion().getByRole('textbox')).toBeEnabled()
      await language(context, item.other)
    }
    const deletion = () => page.locator('section.border-destructive')
    const deleteAccount = async () => {
      await deletion().getByRole('textbox').fill('DELETE')
      await deletion().getByRole('button').last().click()
    }
    const expectLogin = () =>
      page.waitForURL(
        (url) => url.pathname === item.login && url.searchParams.get('redirect') === '/account',
        { timeout: 60_000 },
      )
    const page = await context.newPage()
    try {
      await stubTurnstile(page)
      await simulateClientIp(page)
      await page.goto('/pricing')
      const email = await signUp(page)
      const ban = (banned: boolean) =>
        sql`update "user" set banned = ${banned} where email = ${email}`
      const endSessions = () =>
        sql`delete from session where user_id in (select id from "user" where email = ${email})`
      const credits = page.getByTestId('signup-credits')

      await openAccount()
      await ban(true)
      await deleteAccount()
      await expect(deletion().getByRole('alert')).toHaveText(text('account_errors_user_banned'))
      if (bonus) {
        await credits.getByRole('button').click()
        await expect(credits.getByRole('status')).toHaveText(text('account_errors_user_banned'))
      }
      await expect(page).toHaveURL(/\/account$/)

      await ban(false)
      await endSessions()
      if (bonus) {
        await credits.getByRole('button').click()
        await expect(credits.getByRole('status')).toHaveText(
          text('account_errors_session_required'),
        )
      }
      await expect(page).toHaveURL(/\/account$/)
      await deleteAccount()
      await expectLogin()
      await expect(page.locator('html')).toHaveAttribute('lang', item.page)

      // 登录后回到帐户页
      await hydrated(page)
      const form = page.getByRole('form', { name: text('auth_sign_in_with_password') })
      await form.getByLabel(text('auth_email'), { exact: true }).fill(email)
      await form.getByLabel(text('auth_password'), { exact: true }).fill(PASSWORD)
      await form.getByRole('button', { name: text('auth_sign_in'), exact: true }).click()
      await page.waitForURL((url) => url.pathname === '/account', { timeout: 60_000 })

      // 邮箱已验证后区块里是领取按钮；登录会补发，所以登录之后再标记
      await sql`update "user" set email_verified = true where email = ${email}`

      if (bonus) {
        await openAccount()
        await ban(true)
        await credits.getByRole('button').click()
        await expect(credits.getByRole('status')).toHaveText(text('account_errors_user_banned'))
        await expect(page).toHaveURL(/\/account$/)
        await ban(false)
        await endSessions()
        await credits.getByRole('button').click()
        await expectLogin()
      }
      const [row] = await sql`
        select (select count(*)::int from credit_grant g
          where g.workspace_id = u.id and g.source = 'signup') as grants
        from "user" u where u.email = ${email}`
      // 账号仍在，也没有发出注册积分
      expect(row).toEqual({ grants: 0 })
    } finally {
      await sql.end()
      await context.close()
    }
  })

// 个人空间首页带 #notifications（铃铛「查看全部通知」的去处）：会话失效后从通知区、页头铃铛标记已读，
// 都转到本页语言的登录页，登录后回到同一页同一节；封禁留在本页提示
for (const item of [CASES[0], CASES[2]])
  test(`${item.site} ${item.page}：带 #notifications 的页面会话失效后重新登录，回到同一页同一节`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(180_000)
    const origin = new URL(baseURL ?? 'http://localhost:3000')
    if (item.site === 'east') origin.hostname = 'east.localhost'
    const context = await browser.newContext({ baseURL: origin.origin, locale: 'en-US' })
    const sql = fixtureDb()
    const text = (key: string) => message(key, item.page)
    const page = await context.newPage()
    try {
      await stubTurnstile(page)
      await simulateClientIp(page)
      await page.goto('/pricing')
      const email = await signUp(page)
      await context.addCookies([{ name: 'PARAGLIDE_LOCALE', value: item.page, url: origin.origin }])
      await page.goto('/app')
      await page.waitForURL(/\/app\/u-[a-z0-9]+\/?$/)
      const home = new URL(page.url()).pathname
      await sql`insert into notification (id, user_id, workspace_id, type, title)
        select ${newId()}, u.id, o.id, 'test.completed', 'Fixture' from "user" u, organization o
        where u.email = ${email} and o.slug = ${home.split('/')[2] as string}`
      await page.goto(`${home}#notifications`)
      await hydrated(page)

      const center = page.locator('#notifications')
      const bell = page.getByRole('dialog')
      const markAll = { name: text('notifications_mark_all_read'), exact: true }
      const writes = [
        async () => {
          await center.getByRole('button', markAll).click()
          return center
        },
        async () => {
          await page.getByTestId('notification-bell').click()
          await bell.getByRole('button', markAll).click()
          return bell
        },
      ]
      for (const write of writes) {
        // 通知读出来以后才封禁：已有数据时刷新失败保留列表
        await expect(center.getByRole('button', markAll)).toBeEnabled()
        await sql`update "user" set banned = true where email = ${email}`
        const place = await write()
        await expect(place.getByRole('alert')).toHaveText(text('account_errors_user_banned'))
        await expect(page).toHaveURL(`${origin.origin}${home}#notifications`)
        await sql`update "user" set banned = false where email = ${email}`
        // 铃铛弹层仍开着：先收起，下一轮再打开
        if (place === bell) await page.keyboard.press('Escape')

        await sql`delete from session where user_id in (select id from "user" where email = ${email})`
        await write()
        await page.waitForURL(
          (url) =>
            url.pathname === item.login &&
            url.searchParams.get('redirect') === home &&
            url.hash === '#notifications',
          { timeout: 60_000 },
        )
        await hydrated(page)
        const form = page.getByRole('form', { name: text('auth_sign_in_with_password') })
        await form.getByLabel(text('auth_email'), { exact: true }).fill(email)
        await form.getByLabel(text('auth_password'), { exact: true }).fill(PASSWORD)
        await form.getByRole('button', { name: text('auth_sign_in'), exact: true }).click()
        await page.waitForURL(`${origin.origin}${home}#notifications`, { timeout: 60_000 })
        await hydrated(page)
      }
    } finally {
      await sql.end()
      await context.close()
    }
  })
