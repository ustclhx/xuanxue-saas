import { expect as baseExpect, type Page, test } from '@playwright/test'
import { newId } from '@xuanxue/shared'
import { encodeShareInput } from '../src/features/tools/share.ts'
import { fixtureDb, hydrated, message, PASSWORD, simulateClientIp } from './fixtures.ts'
import { DUMMY_TURNSTILE_TOKEN, stubTurnstile } from './turnstile.ts'

// 公开工具页开着时登录状态变了，再点「从档案带入」「另存为档案」：留在原页，输入与结果不变，按页面语言分别提示
// 封禁、登录过期、换了账号、服务器错误；在另一标签页用原账号登录后，回来再点就能存进去。

const expect = baseExpect.configure({ timeout: 30_000 })

const CASES = [
  {
    site: 'east',
    locale: 'ko',
    path: `/ko/${encodeURIComponent('만세력')}`,
    login: '/ko/login',
    share: { year: '1990', month: '5', day: '15', time: '10:30', gender: 'male' },
    result: '#pillars',
    input: 'input[name="year"], [name="year"]',
  },
  {
    site: 'west',
    locale: 'es',
    path: '/es/numero-de-vida',
    login: '/es/login',
    share: { date: '1987-11-29' },
    result: '#life-path-result',
    input: 'input[name="birthDate"]',
  },
] as const

async function signUp(page: Page, name: string) {
  const email = `tool-session-${name}-${newId()}@example.com`
  const status = await page.evaluate(
    async ({ email, password, token }) =>
      (
        await fetch('/api/auth/sign-up/email', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-turnstile-token': token },
          body: JSON.stringify({ name: 'Tool Session', email, password }),
        })
      ).status,
    { email, password: PASSWORD, token: DUMMY_TURNSTILE_TOKEN },
  )
  expect(status).toBe(200)
  return email
}

for (const item of CASES)
  test(`${item.site} ${item.locale}：工具页带 #r= 时登录状态变了，留在原页，重新登录后能存档案`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(240_000)
    const origin = new URL(baseURL ?? 'http://localhost:3000')
    origin.hostname = `${item.site}.localhost`
    const context = await browser.newContext({ baseURL: origin.origin, locale: 'en-US' })
    const sql = fixtureDb()
    const text = (key: string) => message(key, item.locale)
    const fragment = encodeShareInput(item.share)
    const url = `${origin.origin}${item.path}#r=${fragment}`
    // 出生信息只在地址片段里：任何登录请求与登录页地址都不该带上它
    const leaks: string[] = []
    context.on('request', (request) => {
      const { pathname } = new URL(request.url())
      if (!pathname.startsWith('/api/auth/') && !pathname.endsWith('/login')) return
      if (`${request.url()}${request.postData() ?? ''}`.includes(fragment)) leaks.push(pathname)
    })
    const page = await context.newPage()
    try {
      await stubTurnstile(page)
      await simulateClientIp(page)
      await page.goto('/privacy')
      const other = await signUp(page, 'other')
      const owner = await signUp(page, 'owner')
      const saved = async () => {
        const rows = await sql<{ email: string }[]>`
          select u.email from birth_profile p join "user" u on u.id = p.user_id
          where u.email in (${owner}, ${other})`
        return rows.map((row) => row.email)
      }
      const endSessions = () =>
        sql`delete from session where user_id in
          (select id from "user" where email in (${owner}, ${other}))`
      /** 另一标签页从登录页用邮箱密码登录 */
      const signInElsewhere = async (email: string) => {
        await endSessions()
        const tab = await context.newPage()
        await stubTurnstile(tab)
        await simulateClientIp(tab)
        await tab.goto(`${item.login}?redirect=${encodeURIComponent(item.path)}`)
        await hydrated(tab)
        const form = tab.getByRole('form', { name: text('auth_sign_in_with_password') })
        await form.getByLabel(text('auth_email'), { exact: true }).fill(email)
        await form.getByLabel(text('auth_password'), { exact: true }).fill(PASSWORD)
        await form.getByRole('button', { name: text('auth_sign_in'), exact: true }).click()
        await tab.waitForURL((target) => target.pathname === item.path, { timeout: 60_000 })
        await tab.close()
      }

      await page.goto(url)
      await hydrated(page)
      const bar = page.locator('[data-profile-bar]').first()
      const pick = bar.getByRole('button', { name: text('profiles_pick') })
      const save = bar.getByRole('button', { name: text('profiles_save_as'), exact: true })
      const dialog = page.getByRole('dialog')
      await expect(save).toBeVisible()
      const result = page.locator(item.result)
      await expect(result).toBeVisible()
      const input = page.locator(item.input).first()
      const before = { result: await result.innerText(), input: await input.inputValue() }
      expect(before.input).not.toBe('')

      /** 两个按钮都点一遍，各自显示 `expected`；人留在原页，输入与结果不变 */
      const bothSay = async (pickText: string, saveText = pickText) => {
        await pick.click()
        await expect(bar.getByRole('alert')).toHaveText(pickText)
        await pick.click()
        await save.click()
        await dialog.getByRole('button', { name: text('profiles_save'), exact: true }).click()
        await expect(dialog.getByRole('alert')).toContainText(saveText)
        await page.keyboard.press('Escape')
        await expect(dialog).toHaveCount(0)
        await expect(page).toHaveURL(url)
        expect({ result: await result.innerText(), input: await input.inputValue() }).toEqual(
          before,
        )
      }

      await sql`update "user" set banned = true where email = ${owner}`
      await bothSay(text('account_errors_user_banned'))
      await sql`update "user" set banned = false where email = ${owner}`

      const FUNCTIONS = '**/_serverFn/**'
      await page.route(FUNCTIONS, (route) => route.fulfill({ status: 500, body: '{}' }))
      await bothSay(text('profiles_pick_error'), text('profiles_error_generic'))
      await page.unroute(FUNCTIONS)

      await endSessions()
      await bothSay(text('account_errors_session_required'))

      await signInElsewhere(other)
      await bothSay(text('account_errors_account_switched'))
      expect(await saved()).toEqual([])

      await signInElsewhere(owner)
      await save.click()
      await dialog.getByRole('textbox').fill('Fixture')
      await dialog.getByRole('button', { name: text('profiles_save'), exact: true }).click()
      await expect(dialog).toHaveCount(0)
      expect(await saved()).toEqual([owner])
      await expect(page).toHaveURL(url)
      await pick.click()
      await expect(bar.getByRole('button', { name: /Fixture/ })).toBeVisible()
      expect(leaks).toEqual([])
    } finally {
      await sql.end()
      await context.close()
    }
  })
