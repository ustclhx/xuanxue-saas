import { expect, type Page } from '@playwright/test'
import { selectFeatured } from '../src/features/marketing/home-hub/featured.ts'
import { hydrated } from './fixtures.ts'
import { test } from './proxy-site.ts'

/**
 * 年度报告入口点击与示例展开（docs/analytics.md「年度报告入口与示例」）：Plausible 与 pvuv 各收到一次、属性正确。
 * 两个统计脚本换成行为相同的替身（排队回放、Plausible 立即 keepalive 请求、pvuv 攒批并在页面隐藏时 sendBeacon），
 * 上报在浏览器内拦截，不向真实服务发请求。正式域名经 proxy-site.ts 转到本地。
 */
const HOST = 'ganjiday.com'
const ORIGIN = `https://${HOST}`
const HOME = `${ORIGIN}/zh-hant`
const ANNUAL = encodeURI('/zh-hant/2027流年')
const ZODIAC_YEAR = `${ORIGIN}${encodeURI('/zh-hant/2027生肖運勢')}`
const EVENTS = ['annual_entry_click', 'sample_report_open']

const PLAUSIBLE_STUB = `(() => {
  const send = (n, o) => fetch('https://stats.ganjiday.com/api/event', { method: 'POST', keepalive: true,
    headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ n, u: o.u, p: o.props }) })
  const q = (window.plausible && window.plausible.q) || []
  window.plausible = send
  for (const args of q) send(...args)
})()`
const PVUV_STUB = `(() => {
  let batch = []
  const flush = () => { if (batch.length) navigator.sendBeacon('https://in.pvuv.ai/in', JSON.stringify(batch)); batch = [] }
  const run = (kind, e, p) => { if (kind === 'event') { batch.push({ e, u: location.href, p }); setTimeout(flush, 3000) } }
  const q = (window.pvuv && window.pvuv.q) || []
  window.pvuv = run
  for (const args of q) run(...args)
  addEventListener('pagehide', flush)
})()`

type Sent = { name: string; props: Record<string, string>; url: string }

async function intercept(page: Page) {
  const plausible: Sent[] = []
  const pvuv: Sent[] = []
  /** 打开时统计脚本一直不返回，模拟慢网络 */
  const slow = { on: false }
  const context = page.context()
  const script = (body: string) => async (route: Parameters<Parameters<Page['route']>[1]>[0]) => {
    if (slow.on) return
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
    const body = JSON.parse(route.request().postData() ?? '[]')
    for (const { e, u, p } of [body].flat())
      if (EVENTS.includes(e)) pvuv.push({ name: e, props: p, url: u })
    await route.fulfill({ status: 204, headers })
  })
  const expected: [string, string][] = []
  const pairs = (sent: readonly Sent[]) =>
    sent.map(({ name, props }) => [name, props.placement ?? props.tool])
  return {
    plausible,
    slow,
    /** 两个通道都恰好多收到这一条（之前的也不重复） */
    async expectSent(name: string, value: string) {
      expected.push([name, value])
      await expect.poll(() => pairs(plausible), { timeout: 15_000 }).toEqual(expected)
      await expect.poll(() => pairs(pvuv), { timeout: 15_000 }).toEqual(expected)
    },
  }
}

const open = async (page: Page, url: string) => {
  await page.goto(url)
  await hydrated(page)
  await expect(page.locator('html[data-pvuv-settled]')).toBeAttached({ timeout: 30_000 })
}

test('首页色带、页脚、正文导流各点一次，示例展开一次：两个通道各收到一次', async ({
  page,
  proxySite,
}) => {
  test.setTimeout(120_000)
  const unproxied: string[] = []
  await proxySite(HOST, unproxied)
  const events = await intercept(page)
  const arrived = () => page.waitForURL((url) => url.pathname === ANNUAL)

  await open(page, HOME)
  // 色带只在季节窗口内出现（12-01 至次年 2 月末），窗口外首页没有这个入口
  if (selectFeatured('east', 'zh-Hant').annual) {
    await page.locator('a[data-annual-entry="home_banner"]').click()
    await arrived()
    await events.expectSent('annual_entry_click', 'home_banner')
    await open(page, HOME)
  }
  await page.locator('footer a[data-annual-entry="footer"]').click()
  await arrived()
  await events.expectSent('annual_entry_click', 'footer')

  await open(page, ZODIAC_YEAR)
  await page.locator('main a[data-annual-entry="inline_cta"]').first().click()
  await arrived()
  await events.expectSent('annual_entry_click', 'inline_cta')

  await open(page, `${ORIGIN}${ANNUAL}`)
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

test('统计脚本还没加载完就点页脚入口跳走：下一页补发一次，Plausible 仍记在原页面', async ({
  page,
  proxySite,
}) => {
  test.setTimeout(120_000)
  const unproxied: string[] = []
  await proxySite(HOST, unproxied)
  const events = await intercept(page)
  events.slow.on = true
  // 脚本一直不返回，load 事件等不到
  await page.goto(ZODIAC_YEAR, { waitUntil: 'commit' })
  await hydrated(page)
  await page.locator('footer a[data-annual-entry="footer"]').click({ noWaitAfter: true })
  events.slow.on = false
  await page.waitForURL((url) => url.pathname === ANNUAL)
  await events.expectSent('annual_entry_click', 'footer')
  expect(events.plausible[0]?.url).toBe(ZODIAC_YEAR)
  expect(unproxied, '站点请求必须经本地代理，不能直连生产').toEqual([])
})
