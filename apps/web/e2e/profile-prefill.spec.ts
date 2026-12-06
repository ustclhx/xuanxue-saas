import { expect, type Page, test } from '@playwright/test'
import { newId } from '@xuanxue/shared'
import { defaultBirthValues, toShareInput } from '../src/features/tools/bazi/birth-form-state.ts'
import { encodeShareInput } from '../src/features/tools/share.ts'
import { fixtureDb, PASSWORD, simulateClientIp } from './fixtures.ts'
import { DUMMY_TURNSTILE_TOKEN } from './turnstile.ts'

// 今日面板「用此档案看命盘」与档案页的排盘链接带 `#r=`：各语言八字工具页都要把档案填进表单并直接出盘，
// 包括已经停在工具页时再打开这类链接（浏览器只改片段、不重新加载页面）。
const HYDRATED = { waitUntil: 'networkidle' } as const
const east = (baseURL: string | undefined, path: string) => {
  const url = new URL(path, baseURL ?? 'http://localhost:3000')
  url.hostname = 'east.localhost'
  return url.href
}

const PAGES = [
  { locale: 'zh-Hant', path: `/zh-hant/${encodeURI('八字排盤')}` },
  { locale: 'zh-Hans', path: `/zh-hans/${encodeURI('八字排盘')}` },
  { locale: 'ko', path: `/ko/${encodeURI('만세력')}` },
  { locale: 'ja', path: `/ja/${encodeURI('四柱推命')}` },
  { locale: 'en', path: '/bazi-calculator' },
] as const

const profileHash = (locale: string) =>
  `#r=${encodeShareInput(
    toShareInput({
      ...defaultBirthValues(locale),
      year: '1988',
      month: '4',
      day: '23',
      time: '14:30',
      gender: 'female',
      place: 'tokyo',
    }),
  )}`

async function expectProfileChart(page: Page) {
  const form = page.locator('form').filter({ has: page.locator('input[name="year"]') })
  await expect(form.locator('input[name="year"]')).toHaveValue('1988', { timeout: 30_000 })
  await expect(form.locator('input[name="month"]')).toHaveValue('4')
  await expect(form.locator('input[name="day"]')).toHaveValue('23')
  await expect(form.locator('input[name="time"]')).toHaveValue('14:30')
  await expect(form.locator('input[name="gender"][value="female"]')).toBeChecked()
  await expect(page.locator('#pillars')).toContainText('1988', { timeout: 30_000 })
}

for (const item of PAGES) {
  test(`${item.locale} 八字工具页打开带档案的 #r= 链接即填表出盘`, async ({ page, baseURL }) => {
    test.setTimeout(90_000)
    await page.goto(east(baseURL, `${item.path}${profileHash(item.locale)}`), HYDRATED)
    await expectProfileChart(page)
  })

  test(`${item.locale} 已在八字工具页时打开带档案的链接（只改片段）也填表出盘`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(90_000)
    await page.goto(east(baseURL, item.path), HYDRATED)
    await expect(page.locator('input[name="year"]').first()).toHaveValue('')
    await page.evaluate(
      (href) => {
        const link = document.createElement('a')
        link.href = href
        link.id = 'profile-link'
        link.textContent = 'profile'
        document.body.prepend(link)
      },
      `${item.path}${profileHash(item.locale)}`,
    )
    await page.locator('#profile-link').click()
    await expectProfileChart(page)
  })
}

test('应用区今日面板的命式按钮：日语四柱推命页带入默认档案', async ({ page, baseURL }) => {
  test.setTimeout(90_000)
  await simulateClientIp(page)
  const email = `prefill-${newId()}@example.com`
  await page.goto(east(baseURL, '/ja/register'))
  const status = await page.evaluate(
    async ({ email, password, token }) =>
      (
        await fetch('/api/auth/sign-up/email', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-turnstile-token': token },
          body: JSON.stringify({ name: 'Prefill', email, password }),
        })
      ).status,
    { email, password: PASSWORD, token: DUMMY_TURNSTILE_TOKEN },
  )
  expect(status).toBe(200)
  const sql = fixtureDb()
  try {
    // 应用区按账号语言显示：本用例只验证命式按钮的带入，账号语言直接设为日语
    await sql`update "user" set locale = 'ja' where email = ${email}`
    await sql`
      insert into birth_profile (id, workspace_id, user_id, label, relation, is_default, birth)
      select gen_random_uuid(), o.id, u.id, '本人', 'self', true, ${sql.json({
        calendar: 'solar',
        year: 1988,
        month: 4,
        day: 23,
        time: { hour: 14, minute: 30 },
        gender: 'female',
        location: { city: 'tokyo' },
      })}
      from "user" u join organization o on o.id = u.id where u.email = ${email}`
  } finally {
    await sql.end()
  }
  await page.goto(east(baseURL, '/app'))
  await page
    .getByTestId('today-panel')
    .getByRole('link', { name: 'このプロフィールで命式を見る' })
    .click()
  await expect(page).toHaveURL((url) => decodeURI(url.pathname) === '/ja/四柱推命')
  await expectProfileChart(page)
})
