import { expect } from '@playwright/test'
import { test } from './proxy-site.ts'
import {
  capturePvuv,
  countFjs,
  expectCleanReports,
  expectNoDrops,
  expectNoLeak,
  expectSingleFjs,
  fakeValues,
  fjsTotal,
  flushPvuv,
  PVUV_SCENARIOS,
  reportedAddresses,
  silencePvuv,
  waitForPvuv,
} from './pvuv-privacy.ts'
import { STATS_BROWSER_ARGS } from './stats-outlet.ts'

/**
 * pvuv 上报地址脱敏（features/analytics/pvuv-transport.ts、pvuv-rewrite.ts）与每页最多一份 f.js：pvuv 只在正式域名加载，正式域名又会被升级到 HTTPS，
 * 所以浏览器访问 `https://<正式域名>`，由 Playwright 把这两个域名的请求转给本地 dev 服务器上对应的 `<站点>.localhost`。
 * 加载真实 f.js（需要访问 www.pvuv.ai），统计上报没有出口、只记录（stats-outlet.ts），不向真实服务上报。
 */
test.use({ launchOptions: { args: STATS_BROWSER_ARGS } })

let unproxied: string[] = []
test.beforeEach(() => {
  unproxied = []
})

for (const host of ['arcanumber.com', 'ganjiday.com'])
  for (const scenario of PVUV_SCENARIOS)
    test(`pvuv 上报不含令牌与出生数据（${host}）：${scenario.name}`, async ({
      page,
      proxySite,
    }) => {
      const origin = `https://${host}`
      await proxySite(host, unproxied)
      const fake = fakeValues()
      const captured = await capturePvuv(page)
      const fjsRequests = await countFjs(page)
      try {
        await scenario.run(page, origin, fake, captured)
        await flushPvuv(page)
        await expectNoDrops(page)
        if (scenario.expectReports) {
          await expect.poll(() => reportedAddresses(captured).length).toBeGreaterThan(0)
          await expectSingleFjs(page, fjsRequests)
        } else {
          expect(fjsTotal(fjsRequests), 'f.js 请求次数').toBe(0)
          expect(captured).toEqual([])
        }
        expect(unproxied, '站点请求必须经本地代理，不能直连生产').toEqual([])
        expectNoLeak(captured, fake)
        expectCleanReports(captured, origin)
      } finally {
        await silencePvuv(page)
      }
    })

/** 前提核对：场景里跳进分享页要像线上一样整页重载，靠的是正式域名输出 Cloudflare 脚本；少了它，上面的场景会悄悄跳过这一步 */
for (const host of ['arcanumber.com', 'ganjiday.com'])
  test(`${host} 经本地代理也输出 Cloudflare 脚本`, async ({ page, proxySite }) => {
    await proxySite(host, unproxied)
    await capturePvuv(page)
    await page.goto(`https://${host}/`)
    await expect(page.locator('script[data-cf-beacon]')).toHaveCount(1)
    await silencePvuv(page)
  })

/**
 * 计数本身的防回归：没有提交的导航（返回 204）不换文档。旧文档里之后再出现的第二份 f.js（即使元素随后被删掉）
 * 必须记在同一个文档上，expectSingleFjs 要失败；按「发出过导航请求」分段计数会把它记到新段而漏报。
 */
test('f.js 计数按实际文档归集：204 导航后同一文档的第二份不会漏报', async ({ page, proxySite }) => {
  const host = 'arcanumber.com'
  await proxySite(host, unproxied)
  await capturePvuv(page)
  const counter = await countFjs(page)
  try {
    await page.goto(`https://${host}/pricing`)
    await waitForPvuv(page)
    await expectSingleFjs(page, counter)
    const loader = await counter.currentDocument()
    // 后注册的路由优先：这个地址返回 204，浏览器不提交导航，页面留在原文档
    await page.route(`https://${host}/e2e-no-content`, (route) =>
      route.fulfill({ status: 204, body: '' }),
    )
    const noContent = page.waitForResponse((response) => response.url().endsWith('/e2e-no-content'))
    await page.evaluate(() => window.location.assign('/e2e-no-content'))
    await noContent
    await page.waitForTimeout(500)
    expect(new URL(page.url()).pathname).toBe('/pricing')
    expect(await counter.currentDocument()).toBe(loader)
    // 同一文档再插入一份 f.js，加载后删掉元素：页面上只剩一个，但这个文档请求过两次、插入过两次
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const script = document.createElement('script')
          script.src = 'https://www.pvuv.ai/f.js?e2e-duplicate=1'
          script.onload = script.onerror = () => {
            script.remove()
            resolve()
          }
          document.head.appendChild(script)
        }),
    )
    expect(counter.requests.get(loader)).toBe(2)
    await expect(expectSingleFjs(page, counter)).rejects.toThrow()
  } finally {
    await silencePvuv(page)
  }
})

/**
 * 计数只算主框架：只有同源 iframe 加载 f.js、主框架一次也没加载时，计数必须是 0
 * （否则 DNT / GPC 等「不应加载」的场景会被 iframe 里的脚本误报为已加载）。
 */
test('f.js 计数只算主框架：同源 iframe 加载的不计入', async ({ page }) => {
  const origin = 'https://fixture.example'
  await page.route(`${origin}/**`, (route) => {
    const path = new URL(route.request().url()).pathname
    return route.fulfill({
      status: 200,
      contentType: 'text/html',
      body:
        path === '/frame'
          ? '<!doctype html><script src="https://www.pvuv.ai/f.js?e2e-iframe=1"></script>'
          : '<!doctype html><iframe src="/frame"></iframe>',
    })
  })
  await page.route(/pvuv\.ai\/f\.js/, (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }),
  )
  const counter = await countFjs(page)
  const iframeScript = page.waitForRequest((request) => /e2e-iframe=1/.test(request.url()))
  await page.goto(`${origin}/`)
  await iframeScript
  expect(fjsTotal(counter), '主框架的 f.js 请求次数').toBe(0)
})
