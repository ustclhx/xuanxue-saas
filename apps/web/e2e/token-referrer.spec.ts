import { ADDRESSES, expect, expectClean, serveUnhydrated, setup, test } from './token-referrer.ts'

// 合并前冒烟只留这一条：预渲染页、水合前点页面上的链接离开，下一页真实加载 Plausible 并上报；其余见 token-referrer-nightly.spec.ts
test('重置密码页水合前点链接离开：下一页的来源与统计上报都没有令牌', async ({
  page,
  proxySite,
}) => {
  const origin = 'https://arcanumber.com'
  const unproxied: string[] = []
  await proxySite('arcanumber.com', unproxied)
  const { reports, referrers } = await setup(page)
  await serveUnhydrated(page, `${origin}${ADDRESSES.reset}`)
  await page.goto(`${origin}${ADDRESSES.reset}`)
  await page.locator('a[href="/login"]').first().click()
  await page.waitForURL(`${origin}/login`, { waitUntil: 'commit' })
  await expect
    .poll(() => reports.filter((body) => body.includes('"n":"pageview"')), { timeout: 40_000 })
    .not.toEqual([])
  expect(await referrers()).toEqual(['', `${origin}/`])
  expectClean([...reports, ...(await referrers())])
  expect(unproxied, '站点请求必须经本地代理，不能直连生产').toEqual([])
})
