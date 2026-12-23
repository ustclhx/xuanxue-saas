import { type BrowserContext, expect, type Page, test } from '@playwright/test'
import { hydrated, signOutFromAccountMenu } from './fixtures.ts'
import { signedInVisitor } from './session-fixture.ts'
import { origin, PHONE, YEARLY } from './unlock-return-steps.ts'

// 排盘表单在本标签页记住的出生资料只属于填写时的账号（openspec eastern-tool-pages「同组件多入口」）。
// 要真实的前进后退缓存，浏览器设置与 unlock-return-bfcache.spec.ts 相同；由 playwright.unlock-return.config.ts 每周运行。
test.use({
  viewport: PHONE,
  hasTouch: true,
  channel: 'chromium',
  launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] },
})

const SHICHU = encodeURI('/ja/四柱推命')
/** 带入要等服务端确认账号 */
const SETTLE = { timeout: 20_000 }
const field = (page: Page, name: string) => page.locator(`main form input[name="${name}"]`).first()

async function openForm(page: Page, path: string) {
  await page.goto(path)
  await hydrated(page)
  await expect(page.locator('main form button[type="submit"]').first()).toBeEnabled(SETTLE)
}
async function fill(page: Page) {
  await openForm(page, YEARLY)
  await field(page, 'year').fill('1994')
  await field(page, 'month').fill('11')
  await field(page, 'day').fill('8')
  const saved = await page.evaluate(() => JSON.stringify({ ...sessionStorage }))
  for (const value of ['1994', '11', '8']) expect(saved).toContain(`\\"${value}\\"`)
}
async function expectBlank(page: Page) {
  await hydrated(page)
  await expect(page.locator('main')).toBeVisible(SETTLE)
  // 等账号查询落定，晚到的结果也不能填回来
  await page.waitForTimeout(1_500)
  for (const name of ['year', 'month', 'day']) await expect(field(page, name)).toHaveValue('')
}
/** 去另一个文档再后退。由浏览器缓存原样拿回时 `data-e2e-same` 还在，重新加载后就没了 */
async function awayAndBack(page: Page, meanwhile = async () => {}) {
  await page.evaluate(() => {
    document.documentElement.dataset.e2eSame = ''
    window.location.href = '/privacy'
  })
  await expect(page).toHaveURL(/\/privacy$/, SETTLE)
  await meanwhile()
  await page.evaluate(() => history.back())
  await expect(page).toHaveURL((url) => url.pathname === YEARLY, SETTLE)
}
const signIn = (context: BrowserContext, baseURL: string | undefined) =>
  signedInVisitor(context, origin(baseURL))

test.slow()

test('同一账号：刷新、换到另一个排盘页、后退都带着填过的资料；换了账号后都是空白', async ({
  page,
  context,
  baseURL,
}) => {
  await signIn(context, baseURL)
  await fill(page)
  await page.reload()
  await expect(field(page, 'year')).toHaveValue('1994', SETTLE)
  await openForm(page, SHICHU)
  await expect(field(page, 'year')).toHaveValue('1994', SETTLE)
  await openForm(page, YEARLY)
  await expect(field(page, 'year')).toHaveValue('1994', SETTLE)
  await awayAndBack(page)
  await expect(page.locator('main')).toBeVisible(SETTLE)
  await expect(field(page, 'year')).toHaveValue('1994', SETTLE)
  await expect(page.locator('html')).toHaveAttribute('data-e2e-same', '')

  await awayAndBack(page, async () => void (await signIn(context, baseURL)))
  await expect(page.locator('html')).not.toHaveAttribute('data-e2e-same', '')
  await expectBlank(page)
  await openForm(page, SHICHU)
  await expectBlank(page)
})

test('访客填了再登录仍在；在一个标签页退出后，后退和另一个标签页刷新都是空白', async ({
  page,
  context,
  baseURL,
}) => {
  await fill(page)
  const other = await context.newPage()
  await fill(other)
  await signIn(context, baseURL)
  await page.reload()
  await expect(field(page, 'year')).toHaveValue('1994', SETTLE)

  await page.goto('/pricing')
  await signOutFromAccountMenu(page, 'Fixture Visitor')
  await expect(async () => {
    await page.goBack({ waitUntil: 'commit' })
    expect(new URL(page.url()).pathname).toBe(YEARLY)
  }).toPass()
  await expectBlank(page)
  await other.reload()
  await expectBlank(other)
})
