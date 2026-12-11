import { expect as baseExpect, type Page, type Route, test } from '@playwright/test'
import { newId } from '@xuanxue/shared'
import { encodeShareInput } from '../src/features/tools/share.ts'
import { fixtureDb, hydrated, message, PASSWORD, simulateClientIp } from './fixtures.ts'
import { DUMMY_TURNSTILE_TOKEN, stubTurnstile } from './turnstile.ts'

// 公开工具页开着时登录状态变了，再点「从档案带入」「另存为档案」：留在原页，输入与结果不变，按页面语言分别提示
// 封禁、登录过期、换了账号、服务器错误；在另一标签页用原账号登录后，回来再点就能存进去。
// 「从档案带入」先成功展开、收起过，登录状态变了再展开时，等待期间与失败后都不露出原账号的档案。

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
        const rows = await sql<{ email: string; label: string }[]>`
          select u.email, p.label from birth_profile p join "user" u on u.id = p.user_id
          where u.email in (${owner}, ${other}) order by p.created_at`
        return rows.map((row) => `${row.email} ${row.label}`)
      }
      // 原账号已有一份档案（个人空间的 id 就是用户 id）
      await sql`insert into birth_profile
          (id, workspace_id, user_id, label, relation, is_default, birth)
        select ${newId()}, id, id, 'Original', 'family', true, ${sql.json({
          calendar: 'solar',
          year: 1962,
          month: 9,
          day: 3,
          time: null,
          gender: null,
          location: null,
        })} from "user" where email = ${owner}`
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

      const FUNCTIONS = '**/_serverFn/**'
      const original = bar.getByRole('button', { name: /Original/ })
      /** 登录状态还正常时成功展开一次再收起：之后登录状态变了，不能再露出这份列表 */
      const openAndCollapse = async () => {
        await pick.click()
        await expect(original).toBeVisible()
        await pick.click()
        await expect(original).toHaveCount(0)
      }
      /** 两个按钮都点一遍，各自显示对应的提示；人留在原页，输入与结果不变 */
      const bothSay = async (pickText: string, saveText = pickText) => {
        // 把这次核对压住：等待期间只有加载状态
        let release: () => void = () => {}
        const released = new Promise<void>((resolve) => {
          release = resolve
        })
        const hold = async (route: Route) => {
          await released
          await route.fallback()
        }
        await page.route(FUNCTIONS, hold)
        await pick.click()
        await expect(bar.getByRole('status')).toHaveText(text('profiles_pick_loading'))
        await expect(original).toHaveCount(0)
        release()
        await expect(bar.getByRole('alert')).toHaveText(pickText)
        await expect(original).toHaveCount(0)
        await page.unroute(FUNCTIONS, hold)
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

      await openAndCollapse()
      await sql`update "user" set banned = true where email = ${owner}`
      await bothSay(text('account_errors_user_banned'))
      await sql`update "user" set banned = false where email = ${owner}`

      await openAndCollapse()
      const broken = (route: Route) => route.fulfill({ status: 500, body: '{}' })
      await page.route(FUNCTIONS, broken)
      await bothSay(text('profiles_pick_error'), text('profiles_error_generic'))
      await page.unroute(FUNCTIONS, broken)

      await openAndCollapse()
      await endSessions()
      await bothSay(text('account_errors_session_required'))

      await signInElsewhere(owner)
      await openAndCollapse()
      await signInElsewhere(other)
      await bothSay(text('account_errors_account_switched'))
      expect(await saved()).toEqual([`${owner} Original`])

      await signInElsewhere(owner)
      await save.click()
      await dialog.getByRole('textbox').fill('Fixture')
      await dialog.getByRole('button', { name: text('profiles_save'), exact: true }).click()
      await expect(dialog).toHaveCount(0)
      expect(await saved()).toEqual([`${owner} Original`, `${owner} Fixture`])
      await expect(page).toHaveURL(url)
      await pick.click()
      await expect(bar.getByRole('button', { name: /Fixture/ })).toBeVisible()
      expect(leaks).toEqual([])
    } finally {
      await sql.end()
      await context.close()
    }
  })
