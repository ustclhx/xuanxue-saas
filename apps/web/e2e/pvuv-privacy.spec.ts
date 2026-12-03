import { expect, type Page, test } from '@playwright/test'
import {
  capturePvuv,
  countFjs,
  expectNoDrops,
  expectNoLeak,
  expectSingleFjs,
  fakeValues,
  flushPvuv,
  PVUV_SCENARIOS,
  reportedAddresses,
  silencePvuv,
} from './pvuv-privacy.ts'

/**
 * pvuv 上报地址脱敏（features/analytics/pvuv-transport.ts、pvuv-rewrite.ts）与每页最多一份 f.js：pvuv 只在正式域名加载，正式域名又会被升级到 HTTPS，
 * 所以浏览器访问 `https://<正式域名>`，由 Playwright 把这两个域名的请求转给本地 dev 服务器上对应的 `<站点>.localhost`。
 * 加载真实 f.js（需要访问 www.pvuv.ai），发往 in.pvuv.ai 的请求全部在浏览器内拦截应答，不向真实服务上报。
 */
const LOCAL_SITE: Record<string, string> = { 'arcanumber.com': 'west', 'ganjiday.com': 'east' }

/**
 * 把正式域名的请求转给本地 `<站点>.localhost`。浏览器跟随被 fulfill 的 3xx 时，后续请求不会再进入路由（会直连线上站点），
 * 所以页面导航的跳转改由一段本地 HTML 执行 `location.replace`，资源请求在服务端跟随；
 * 每个响应带标记头，未经代理的站点响应直接判失败，防止误连生产。
 */
async function proxySite(page: Page, host: string, local: URL) {
  const localHost = `${LOCAL_SITE[host]}.localhost${local.port ? `:${local.port}` : ''}`
  await page.route(`https://${host}/**`, async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const document = request.resourceType() === 'document'
    const response = await route.fetch({
      url: `${local.origin}${url.pathname}${url.search}`,
      headers: { ...request.headers(), host: localHost },
      maxRedirects: document ? 0 : 5,
    })
    const headers: Record<string, string> = { ...response.headers(), [PROXIED]: '1' }
    const location = headers.location
    if (document && location && response.status() >= 300 && response.status() < 400) {
      const target = new URL(location.replace(/^https?:\/\/[^/]+/, ''), `https://${host}`).href
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/html', [PROXIED]: '1' },
        body: `<!doctype html><script>location.replace(${JSON.stringify(target)})</script>`,
      })
      return
    }
    await route.fulfill({ response, headers })
  })
  page.on('response', (response) => {
    if (new URL(response.url()).host === host && !response.headers()[PROXIED])
      unproxied.push(response.url())
  })
}

const PROXIED = 'x-e2e-proxied'
let unproxied: string[] = []
test.beforeEach(() => {
  unproxied = []
})

for (const host of ['arcanumber.com', 'ganjiday.com'])
  for (const scenario of PVUV_SCENARIOS)
    test(`pvuv 上报不含令牌与出生数据（${host}）：${scenario.name}`, async ({ page, baseURL }) => {
      const origin = `https://${host}`
      await proxySite(page, host, new URL(baseURL ?? 'http://localhost:3000'))
      const fake = fakeValues()
      const captured = await capturePvuv(page)
      const fjsRequests = countFjs(page)
      try {
        await scenario.run(page, origin, fake, captured)
        await flushPvuv(page)
        await expectNoDrops(page)
        if (scenario.expectReports) {
          await expect.poll(() => reportedAddresses(captured).length).toBeGreaterThan(0)
          await expectSingleFjs(page, fjsRequests)
        } else {
          expect(fjsRequests(), 'f.js 请求次数').toBe(0)
          expect(captured).toEqual([])
        }
        expect(unproxied, '站点请求必须经本地代理，不能直连生产').toEqual([])
        expectNoLeak(captured, fake)
        for (const address of reportedAddresses(captured))
          expect(address).not.toMatch(/[?#](?!utm_)/)
      } finally {
        await silencePvuv(page)
      }
    })
