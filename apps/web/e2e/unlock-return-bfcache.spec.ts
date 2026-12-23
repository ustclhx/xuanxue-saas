import { type BrowserContext, expect, type Page, test } from '@playwright/test'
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

const asksViewer = (url: string) => {
  const id = url.split('/_serverFn/')[1]?.split('?')[0] ?? ''
  return Buffer.from(id, 'base64url').toString().includes('getViewerSpaces')
}

/** 从付款页后退，账号还没确认就点站名去首页，随后才放行答复；返回至今查过几次账号 */
async function homeBeforeAnswer(page: Page, context: BrowserContext) {
  await choosePack(page)
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let asked = 0
  await context.route('**/_serverFn/**', async (route) => {
    if (asksViewer(route.request().url())) {
      asked++
      await held
    }
    await route.continue()
  })
  await page.evaluate(() => history.back())
  await expect.poll(() => asked).toBeGreaterThan(0)
  await hydrated(page)
  await page.locator('header a[href="/"]').first().click()
  await expect(page).toHaveURL(/\/$/)
  await expect(toolForm(page).locator('input[name="name"]')).toHaveCount(0)
  const answered = page.waitForResponse((response) => asksViewer(response.url()))
  release()
  await answered
  await page.waitForTimeout(500)
  return () => asked
}

test('账号还没确认就点站名去了首页：迟到的答复不碰首页，再后退仍能恢复', async ({
  page,
  context,
}) => {
  await homeBeforeAnswer(page, context)

  // 离开首页再从浏览器缓存回来：不遮、不重新加载（重新加载后这个标记就没了）
  await page.evaluate(() => {
    window.addEventListener('pageshow', (event) => {
      const main = document.querySelector('main') as HTMLElement
      document.documentElement.dataset.e2eCached = `${event.persisted} ${getComputedStyle(main).visibility}`
    })
    window.location.href = '/privacy'
  })
  await expect(page).toHaveURL(/\/privacy$/)
  await page.evaluate(() => history.back())
  await expect(page).toHaveURL(/\/$/)
  await page.waitForTimeout(1_000)
  await expect(page.locator('html')).toHaveAttribute('data-e2e-cached', 'true visible')

  await page.evaluate(() => history.back())
  await expect(name(page)).toHaveValue(/^ada lovelace$/i, { timeout: 20_000 })
})

test('账号还没确认就去了首页，随后在另一标签页换了账号：后退时重新查账号，空白表单', async ({
  page,
  context,
  baseURL,
}) => {
  const asked = await homeBeforeAnswer(page, context)
  const before = asked()
  await signedInVisitor(context, origin(baseURL))
  await page.evaluate(() => history.back())
  await expect.poll(asked).toBe(before + 1)
  await expect(name(page)).toBeVisible({ timeout: 20_000 })
  await page.waitForTimeout(1_000)
  await expect(name(page)).toHaveValue('')
  await expect(page.locator('[data-part="year"]')).toHaveValue('')
  await expect(page.locator('#life-path')).toHaveCount(0)
})
