import { expect, type Page } from '@playwright/test'
import { openedTab } from './opened-tab.ts'
import { test } from './proxy-site.ts'

/**
 * 年度报告入口点击与示例展开（docs/analytics.md「年度报告入口与示例」）：Plausible 与 pvuv 各收到一次、属性正确。
 * 两个统计脚本换成行为相同的替身（排队回放、Plausible 立即 keepalive 请求、pvuv 攒批并在页面隐藏时 sendBeacon），
 * 上报在浏览器内拦截，不向真实服务发请求。正式域名经 proxy-site.ts 转到本地。
 * 页面离开时发出的 sendBeacon 不经过 Playwright 的路由拦截，会直接发到网络：所以换成写进本标签的 sessionStorage，
 * 到下一页再读；两个统计主机另外解析到本机的无效端口，拦截漏掉时也到不了真实服务。
 */
test.use({
  launchOptions: {
    args: [
      '--host-resolver-rules=MAP *.pvuv.ai 127.0.0.1:9,MAP pvuv.ai 127.0.0.1:9,MAP stats.ganjiday.com 127.0.0.1:9',
    ],
  },
})
const BEACONS = 'e2e-beacons'

const EVENTS = ['annual_entry_click', 'sample_report_open']

const PLAUSIBLE_STUB = `(() => {
  const send = (n, o) => fetch('https://stats.ganjiday.com/api/event', { method: 'POST', keepalive: true,
    headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ n, u: o.u, p: o.props }) })
  const q = (window.plausible && window.plausible.q) || []
  window.plausible = send
  for (const args of q) send(...args)
})()`
const PVUV_STUB = `(() => {
  const s = document.currentScript.dataset.site
  let batch = []
  const flush = () => { if (batch.length) navigator.sendBeacon('https://in.pvuv.ai/in', JSON.stringify(batch)); batch = [] }
  const run = (kind, e, p) => { if (kind === 'event') { batch.push({ s, e, u: location.href, p }); setTimeout(flush, 3000) } }
  const q = (window.pvuv && window.pvuv.q) || []
  window.pvuv = run
  for (const args of q) run(...args)
  addEventListener('pagehide', flush)
})()`

type Sent = { name: string; props: Record<string, string>; url: string }

async function intercept(page: Page) {
  const plausible: Sent[] = []
  const pvuv: Sent[] = []
  const context = page.context()
  await context.addInitScript((key) => {
    Navigator.prototype.sendBeacon = (_url, data) => {
      const earlier: unknown[] = JSON.parse(sessionStorage.getItem(key) ?? '[]')
      sessionStorage.setItem(key, JSON.stringify([...earlier, String(data)]))
      return true
    }
  }, BEACONS)
  const recordPvuv = (text: string) => {
    for (const { e, u, p } of [JSON.parse(text)].flat())
      if (EVENTS.includes(e)) pvuv.push({ name: e, props: p, url: u })
  }
  /** 取走页面离开时记下的 pvuv 上报 */
  const takeBeacons = async () => {
    const texts: string[] = await page.evaluate((key) => {
      const value = JSON.parse(sessionStorage.getItem(key) ?? '[]')
      sessionStorage.removeItem(key)
      return value
    }, BEACONS)
    texts.forEach(recordPvuv)
  }
  const script = (body: string) => async (route: Parameters<Parameters<Page['route']>[1]>[0]) => {
    await route.fulfill({ contentType: 'text/javascript', body })
  }
  await context.route(/static\.cloudflareinsights\.com/, (route) => route.abort())
  await context.route('https://stats.ganjiday.com/js/**', script(PLAUSIBLE_STUB))
  await context.route('https://www.pvuv.ai/f.js', script(PVUV_STUB))
  const headers = { 'access-control-allow-origin': '*' }
  await context.route('https://stats.ganjiday.com/api/event', async (route) => {
    const { n, u, p } = JSON.parse(route.request().postData() ?? '{}')
    if (EVENTS.includes(n)) plausible.push({ name: n, props: p, url: u })
    await route.fulfill({ status: 202, headers })
  })
  await context.route('https://in.pvuv.ai/**', async (route) => {
    recordPvuv(route.request().postData() ?? '[]')
    await route.fulfill({ status: 204, headers })
  })
  const expected: [string, string][] = []
  const pairs = (sent: readonly Sent[]) =>
    sent.map(({ name, props }) => [name, props.placement ?? props.tool])
  return {
    /** 两个通道都恰好多收到这一条（之前的也不重复） */
    async expectSent(name: string, value: string) {
      expected.push([name, value])
      await expect.poll(() => pairs(plausible), { timeout: 30_000 }).toEqual(expected)
      await expect
        .poll(
          async () => {
            await takeBeacons()
            return pairs(pvuv)
          },
          { timeout: 30_000 },
        )
        .toEqual(expected)
    },
  }
}

const open = async (page: Page, url: string) => {
  await page.goto(url)
  // 本文件在冒烟里最先运行，开发服务器冷启动时水合可能超过 hydrated() 的 30 秒
  await expect(page.locator('html[data-hydrated]')).toBeAttached({ timeout: 60_000 })
  await expect(page.locator('html[data-pvuv-settled]')).toBeAttached({ timeout: 30_000 })
}

test('东方站：首页色带、页脚、正文导流与新标签各点一次，示例展开一次，两个通道各收到一次', async ({
  page,
  proxySite,
}) => {
  test.setTimeout(240_000)
  const annual = encodeURI('/zh-hant/2027流年')
  const url = (path: string) => `https://ganjiday.com${encodeURI(path)}`
  const unproxied: string[] = []
  await proxySite('ganjiday.com', unproxied)
  const events = await intercept(page)
  const arrived = () => page.waitForURL(({ pathname }) => pathname === annual)

  await open(page, url('/zh-hant'))
  await page.locator('a[data-annual-entry="home_banner"]').click()
  await arrived()
  await events.expectSent('annual_entry_click', 'home_banner')

  await open(page, url('/zh-hant'))
  const footer = page.locator('footer a[data-annual-entry="footer"]')
  // Ctrl／⌘ 点击在新标签打开，原页面留在原处；新标签不经代理，请求被中断，不会连到正式站点
  const tab = await openedTab(page, () => footer.click({ modifiers: ['ControlOrMeta'] }))
  expect(new URL(tab).pathname).toBe(annual)
  await events.expectSent('annual_entry_click', 'footer')
  expect(new URL(page.url()).pathname).toBe('/zh-hant')
  await footer.click()
  await arrived()
  await events.expectSent('annual_entry_click', 'footer')

  // 页面组件里手写的导流带
  await open(page, url('/zh-hant/2027生肖運勢'))
  await page.locator('main a[data-annual-entry="inline_cta"]').first().click()
  await arrived()
  await events.expectSent('annual_entry_click', 'inline_cta')

  // content/ 正文里的句内链接：标记在内容构建时加上，这一页没有手写的导流带
  await open(page, url('/zh-hant/八字/大運/'))
  await page.locator('main p a[data-annual-entry="inline_cta"]').click()
  await arrived()
  await events.expectSent('annual_entry_click', 'inline_cta')

  await open(page, `https://ganjiday.com${annual}`)
  await page.fill('input[name=year]', '1992')
  await page.fill('input[name=month]', '2')
  await page.fill('input[name=day]', '18')
  await page.fill('[data-part=hour]', '10')
  await page.fill('[data-part=minute]', '30')
  await page.locator('form button[type=submit]').click()
  const toggle = page.getByTestId('annual-sample').getByRole('button').first()
  // 展开、收起、再展开：只记一次
  for (const expanded of ['true', 'false', 'true']) {
    await toggle.click({ timeout: 30_000 })
    await expect(toggle).toHaveAttribute('aria-expanded', expanded)
  }
  await events.expectSent('sample_report_open', 'annual-east')
  expect(unproxied, '站点请求必须经本地代理，不能直连生产').toEqual([])
})

test('西方站：从首页色带进年度报告页，脚本展开示例不记，键盘展开记一次', async ({
  page,
  proxySite,
}) => {
  test.setTimeout(180_000)
  const unproxied: string[] = []
  await proxySite('arcanumber.com', unproxied)
  const events = await intercept(page)

  await open(page, 'https://arcanumber.com/')
  await page.locator('a[data-annual-entry="home_banner"]').click()
  await page.waitForURL(({ pathname }) => pathname === '/yearly-forecast')
  await events.expectSent('annual_entry_click', 'home_banner')

  await open(page, 'https://arcanumber.com/yearly-forecast')
  const birth = page.locator('[data-field="date"]')
  await birth.locator('[data-part=year]').fill('1992')
  await birth.locator('[data-part=month]').fill('2')
  await birth.locator('[data-part=day]').fill('18')
  await page.locator('form button[type=submit]').click()
  const toggle = page.getByTestId('annual-sample').getByRole('button').first()
  await toggle.waitFor({ timeout: 30_000 })
  await toggle.evaluate((button: HTMLButtonElement) => button.click())
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await toggle.focus()
  for (const expanded of ['false', 'true', 'false', 'true']) {
    await page.keyboard.press('Enter')
    await expect(toggle).toHaveAttribute('aria-expanded', expanded)
  }
  await events.expectSent('sample_report_open', 'annual-west')
  expect(unproxied, '站点请求必须经本地代理，不能直连生产').toEqual([])
})
