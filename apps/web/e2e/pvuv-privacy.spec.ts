import { expect, type Page, test } from '@playwright/test'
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
/**
 * 转给本地时的请求头：Host 换成本地站点；服务端函数的同源保护按本地地址核对来源（Origin，没有时看 Referer），
 * 两者里的正式域名换成本地地址。只在测试代理里换，线上校验不变。
 */
function localHeaders(headers: Record<string, string>, host: string, localOrigin: string) {
  const production = `https://${host}`
  const swap = (value: string | undefined) =>
    value?.startsWith(production) ? `${localOrigin}${value.slice(production.length)}` : value
  const result: Record<string, string> = { ...headers, host: new URL(localOrigin).host }
  for (const name of ['origin', 'referer']) {
    const value = swap(headers[name])
    if (value !== undefined) result[name] = value
  }
  return result
}

async function proxySite(page: Page, host: string, local: URL) {
  const localHost = `${LOCAL_SITE[host]}.localhost${local.port ? `:${local.port}` : ''}`
  await page.route(`https://${host}/**`, async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const document = request.resourceType() === 'document'
    const fetchLocal = () =>
      route.fetch({
        url: `${local.origin}${url.pathname}${url.search}`,
        headers: localHeaders(request.headers(), host, `${local.protocol}//${localHost}`),
        maxRedirects: document ? 0 : 5,
      })
    // 本地开发服务器在整页换页（应用区守卫转去登录页）的大批模块请求中偶尔重置连接（2026-12-03 本地 6 次里 2 次
    // read ECONNRESET）：只对这一种代理连接错误再取一次，其余错误照常失败
    const response = await fetchLocal().catch((error: unknown) => {
      if (error instanceof Error && error.message.includes('ECONNRESET')) return fetchLocal()
      throw error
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

/**
 * 计数本身的防回归：没有提交的导航（返回 204）不换文档。旧文档里之后再出现的第二份 f.js（即使元素随后被删掉）
 * 必须记在同一个文档上，expectSingleFjs 要失败；按「发出过导航请求」分段计数会把它记到新段而漏报。
 */
test('f.js 计数按实际文档归集：204 导航后同一文档的第二份不会漏报', async ({ page, baseURL }) => {
  const host = 'arcanumber.com'
  await proxySite(page, host, new URL(baseURL ?? 'http://localhost:3000'))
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
