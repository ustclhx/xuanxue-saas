import { expect, type Page, test } from '@playwright/test'
import { hydrated } from './fixtures.ts'
import { signedInVisitor } from './session-fixture.ts'
import { choosePack, numerologyResult, origin, PHONE, toolForm } from './unlock-return-steps.ts'

// 事项 391：真实浏览器的前进 / 后退缓存。默认的精简版浏览器不支持它，完整版要去掉一个默认参数才打开
// （这两项须整个文件一起设），由 playwright.unlock-return.config.ts 在夜间运行。
test.use({
  viewport: PHONE,
  hasTouch: true,
  channel: 'chromium',
  launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] },
})

const name = (page: Page) => toolForm(page).locator('input[name="name"]')

/** 去付款页，再用浏览器的后退回来；确认页面确实是从缓存拿回来的，且回来的第一刻正文就已遮住 */
async function payThenBack(page: Page, beforeBack = async () => {}) {
  await page.evaluate(() =>
    window.addEventListener('pageshow', (event) => {
      if (event.persisted)
        sessionStorage.setItem(
          'e2e.cached',
          getComputedStyle(document.querySelector('main') as HTMLElement).visibility,
        )
    }),
  )
  const order = await choosePack(page)
  await beforeBack()
  // goBack() 等的是新的加载事件，从缓存回来时没有
  await page.evaluate(() => history.back())
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('e2e.cached')).catch(() => null))
    .toBe('hidden')
  await hydrated(page)
  await expect(page.locator('main')).toBeVisible()
  await page.evaluate(() => sessionStorage.removeItem('e2e.cached'))
  return order
}

test.beforeEach(async ({ page, context, baseURL }) => {
  // 付款替身会立刻跳回；换成停得住的假付款页（同站另一条路径，由浏览器真实加载）
  await context.route('**/billing-return?**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>fixture payment page</title>',
    }),
  )
  await signedInVisitor(context, origin(baseURL))
  await numerologyResult(page, 'Ada Lovelace', '1990-02-03')
})

test('同一账号连续两次后退：内容都在，按钮可点，每次都能正常开单', async ({ page }) => {
  const first = await payThenBack(page)
  await expect(name(page)).toHaveValue(/^ada lovelace$/i, { timeout: 20_000 })
  const second = await payThenBack(page)
  expect(second).not.toBe(first)
  await expect(name(page)).toHaveValue(/^ada lovelace$/i, { timeout: 20_000 })
})

test('第二次后退前换了账号：空白表单，不显示上一个人的内容', async ({ page, context, baseURL }) => {
  await payThenBack(page)
  await expect(name(page)).toHaveValue(/^ada lovelace$/i, { timeout: 20_000 })
  await payThenBack(page, () => signedInVisitor(context, origin(baseURL)).then(() => {}))
  await expect(name(page)).toBeVisible()
  await expect(name(page)).toHaveValue('')
  await expect(page.locator('[data-part="year"]')).toHaveValue('')
  await expect(page.locator('#life-path')).toHaveCount(0)
})
