import {
  expect,
  expectClean,
  gate,
  hide,
  holdHydration,
  hydrated,
  markDocument,
  navigateToPricing,
  RESET,
  SHARE,
  sameDocument,
  servePrerendered,
  setup,
  TOKEN,
  test,
  WEST,
} from './token-address/page.ts'

// 合并前冒烟只留最关键的两条，其余在夜间的 token-address.spec.ts；公共步骤与说明见 token-address/page.ts
test.setTimeout(100_000)

test('重置密码页水合前点链接离开：下一页的来源与统计上报都没有令牌', async ({ page }) => {
  const { all } = await setup(page)
  await servePrerendered(page, `${WEST}${RESET}`, { unhydrated: true })
  await page.goto(`${WEST}${RESET}`)
  await page.locator('a[href="/login"]').first().click()
  await page.waitForURL(`${WEST}/login`, { waitUntil: 'commit' })
  expect(await page.evaluate(() => document.referrer)).toBe(`${WEST}/`)
  await hydrated(page)
  await expect.poll(all).toContain('"n":"pageview"')
  expectClean(await all())
})

test('普通页刷新后水合前后退到分享页：Cloudflare 脚本不启动、不上报，页面不刷新；整页打开普通页才恢复', async ({
  page,
}) => {
  const { script, all } = await setup(page)
  await page.goto(`${WEST}${SHARE}`)
  await hydrated(page)
  await navigateToPricing(page)
  expect(script.requests).toBe(0)

  const download = gate()
  script.hold = download.opened
  await holdHydration(page, download.opened)
  await page.reload({ waitUntil: 'commit' })
  await expect.poll(() => script.requests, { timeout: 30_000 }).toBe(1)
  await markDocument(page)
  const popped = page.waitForEvent('console', (message) => message.text() === 'e2e-popstate')
  await page.evaluate(() => history.back())
  await popped
  expect(page.url()).toContain(TOKEN)
  await expect(page.locator('html[data-hydrated]')).toHaveCount(0)
  download.open()
  await expect(page.locator('[data-share-page]')).toBeVisible({ timeout: 30_000 })
  await hydrated(page)
  await hide(page)
  expect(await all()).not.toContain('"location"')
  expect(await sameDocument(page)).toBe(true)

  await page.goto(`${WEST}/privacy`)
  await expect.poll(all).toMatch(/"location":"[^"]*\/privacy"/)
  expectClean(await all())
})
