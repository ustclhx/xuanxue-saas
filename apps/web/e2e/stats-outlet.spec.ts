import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, type Page, test } from '@playwright/test'
import { capturePvuv, expectPrivateReports, fakeValues, PVUV_SITE_BY_HOST } from './pvuv-privacy.ts'
import {
  closeStatsOutlet,
  STATS_BROWSER_ARGS,
  type StatsReport,
  settleStatsReports,
} from './stats-outlet.ts'

/**
 * 线上只读用例的统计出口（stats-outlet.ts）：离页时发的 sendBeacon 与 keepalive 请求也只被记录、没有发出。
 * 用本机服务端按收到的请求计数，不碰线上；不关出口的对照必须收得到，证明计数有效。
 */
test.use({ launchOptions: { args: STATS_BROWSER_ARGS } })

test('统计主机在浏览器里连不上，开着系统代理也一样', async ({ page }) => {
  await expect(page.goto('https://www.pvuv.ai/f.js')).rejects.toThrow('ERR_CONNECTION_REFUSED')
})

/** 本机服务端：记下收到的上报路径，其余地址返回空白页 */
async function countReports(run: (port: number, received: string[]) => Promise<void>) {
  const received: string[] = []
  const server = createServer((request, response) => {
    response.setHeader('access-control-allow-origin', '*')
    if (/^\/(?:in|cdn-cgi\/rum)/.test(request.url ?? '')) {
      received.push(request.url ?? '')
      response.writeHead(204).end()
    } else response.setHeader('content-type', 'text/html').end('<!doctype html><title>x</title>')
  }).listen(0)
  try {
    await new Promise((resolve) => server.once('listening', resolve))
    await run((server.address() as AddressInfo).port, received)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

for (const closed of [false, true])
  test(
    closed
      ? '关上出口：离页上报逐条记录，服务端一条也收不到'
      : '对照：不关出口时服务端收得到离页上报',
    async ({ page }) =>
      countReports(async (port, received) => {
        const reports: StatsReport[] = []
        if (closed)
          await closeStatsOutlet(
            page.context(),
            (report) => reports.push(report),
            'stats\\.localhost',
          )
        await page.goto(`http://localhost:${port}/first`)
        // 独立统计主机，以及 Cloudflare 往当前站点自己发的两种路径
        const urls = [
          `http://stats.localhost:${port}/in?from=page`,
          `http://localhost:${port}/cdn-cgi/rum`,
          `http://localhost:${port}/cdn-cgi/rum?from=page`,
          `http://localhost:${port}/cdn-cgi/rum/`,
          `http://localhost:${port}/cdn-cgi/rum/?from=page`,
        ]
        await page.evaluate((urls) => {
          addEventListener('pagehide', () => {
            for (const url of urls) {
              navigator.sendBeacon(url, 'beacon')
              navigator.sendBeacon(url, new Blob(['blob']))
              void fetch(url, { method: 'POST', keepalive: true, body: 'keepalive' })
            }
          })
        }, urls)
        await page.goto(`http://localhost:${port}/second`)
        const sent = urls.flatMap((url) =>
          ['beacon', 'blob', 'keepalive'].map((b) => `${url} ${b}`),
        )
        if (!closed) {
          await expect.poll(() => received.length).toBe(sent.length)
          return
        }
        await settleStatsReports(page.context())
        expect(reports.map(({ url, body }) => `${url} ${body}`).sort()).toEqual(sent.sort())

        const status = await page.evaluate(async (api) => {
          const xhr = new XMLHttpRequest()
          xhr.open('POST', `${api}?xhr`)
          const done = new Promise((resolve) => xhr.addEventListener('load', resolve))
          xhr.send('xhr')
          await done
          return [xhr.status, (await fetch(`${api}?fetch`, { method: 'POST', body: 'fetch' })).ok]
        }, `http://stats.localhost:${port}/in`)
        expect(status).toEqual([204, true])
        await settleStatsReports(page.context())
        expect(reports.length).toBe(sent.length + 2)

        // 页面脚本替换管不到的发送方式（图片）由路由接住；统计主机上不在名单里的脚本也不下载
        const fallback = [
          `http://localhost:${port}/cdn-cgi/rum?image`,
          `http://localhost:${port}/cdn-cgi/rum/?image`,
          'https://stats.ganjiday.com/js/other.js',
          'https://static.cloudflareinsights.com/other.js',
        ]
        await page.evaluate(async (urls) => {
          for (const src of urls)
            await new Promise((resolve) => {
              const image = new Image()
              image.onload = image.onerror = resolve
              image.src = src
            })
        }, fallback)
        expect(reports.filter(({ type }) => type === 'image').map(({ url }) => url)).toEqual(
          fallback,
        )

        // 三家的真实地址同样只被记录
        const vendors = [
          'https://in.pvuv.ai/in',
          'https://stats.ganjiday.com/api/event',
          'https://cloudflareinsights.com/cdn-cgi/rum',
        ]
        await page.evaluate((urls) => {
          addEventListener('pagehide', () => {
            for (const url of urls) navigator.sendBeacon(url, 'leaving')
          })
        }, vendors)
        await page.goto(`http://localhost:${port}/third`)
        await settleStatsReports(page.context())
        expect(
          reports
            .filter(({ body }) => body === 'leaving')
            .map(({ url }) => url)
            .sort(),
        ).toEqual([...vendors].sort())
        // 留出时间让漏发的请求到达
        await page.waitForTimeout(500)
        expect(received).toEqual([])
      }),
  )

const ORIGIN = 'https://arcanumber.com'
const API = 'https://in.pvuv.ai/in'
/** 正式域名的空白页（就地应答，不访问线上），出口已关 */
async function openBlank(page: Page) {
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>x</title>' }),
  )
  const captured = await capturePvuv(page)
  await page.goto(`${ORIGIN}/`)
  return captured
}
const event = (u: string) =>
  JSON.stringify({ e: 'pageview', s: PVUV_SITE_BY_HOST['arcanumber.com'], u })

test('各种正文都还原成文字，离页时也一样', async ({ page }) => {
  const captured = await openBlank(page)
  const send = (leaving: boolean) =>
    page.evaluate(
      ({ api, leaving }) => {
        const bytes = (text: string) => new TextEncoder().encode(text)
        const form = (value: string | Blob) => {
          const data = new FormData()
          data.append('正文', value)
          return data
        }
        const run = () => {
          navigator.sendBeacon(api, bytes('视图'))
          navigator.sendBeacon(api, bytes('缓冲区').buffer)
          navigator.sendBeacon(api, new Blob([bytes('二进制块'), new Blob(['嵌套'])]))
          navigator.sendBeacon(api, new URLSearchParams({ q: 'params' }))
          navigator.sendBeacon(api, form('表单'))
          navigator.sendBeacon(api, form(new File(['附件正文'], 'a.txt')))
          const init = { method: 'POST', body: '请求', keepalive: true }
          void fetch(new Request(api, init))
          void fetch(new Request(new Request(api, init)))
        }
        if (leaving) return addEventListener('pagehide', run)
        run()
        // 只能异步读的
        navigator.sendBeacon(api, new Blob(['切片正文']).slice(0, 6))
        void fetch(new Request(api, { method: 'POST', body: '克隆' }).clone())
      },
      { api: API, leaving },
    )
  const now = [
    '视图',
    '缓冲区',
    '二进制块嵌套',
    'q=params',
    '正文=表单',
    '正文=a.txt:附件正文',
    '请求',
    '请求',
  ]
  await send(false)
  await settleStatsReports(page.context())
  expect(captured.map(({ body }) => body).sort()).toEqual([...now, '切片', '克隆'].sort())

  captured.length = 0
  await send(true)
  await page.goto(`${ORIGIN}/next`)
  await settleStatsReports(page.context())
  expect(captured.map(({ body }) => body).sort()).toEqual(now.sort())
})

test('一条正常事件不能掩盖异常的那条', async ({ page }) => {
  const fake = fakeValues()
  const captured = await openBlank(page)
  const check = () => expectPrivateReports(page, captured, fake, ORIGIN)
  const normal = () =>
    page.evaluate(([api, body]) => navigator.sendBeacon(api, body), [
      API,
      event(`${ORIGIN}/`),
    ] as const)
  await normal()
  await check()
  expect(captured).toHaveLength(1)

  // 带测试标记，且正文是二进制
  await page.evaluate(
    ([api, body]) => navigator.sendBeacon(api, new Blob([new TextEncoder().encode(body)])),
    [API, event(`${ORIGIN}/${fake.resetToken}`)] as const,
  )
  await expect(check()).rejects.toThrow(fake.resetToken)

  // 读得到、但不是事件
  captured.length = 0
  await normal()
  await page.evaluate((api) => navigator.sendBeacon(api, 'not json'), API)
  await expect(check()).rejects.toThrow(`不是 JSON，无法核对内容：ping ${API}`)
})

for (const [name, send] of [
  ['不是文字', (api: string) => void navigator.sendBeacon(api, new Uint8Array([0x7b, 0xff, 0xfe]))],
  [
    '没读完就离页',
    (api: string) =>
      addEventListener('pagehide', () => {
        navigator.sendBeacon(api, new Blob(['{"e":"x"}']).slice(0))
      }),
  ],
] as const)
  test(`一条正常事件加一条读不到正文的必须失败：${name}`, async ({ page }) => {
    const captured = await openBlank(page)
    await page.evaluate(([api, body]) => navigator.sendBeacon(api, body), [
      API,
      event(`${ORIGIN}/`),
    ] as const)
    await page.evaluate(send, API)
    await page.goto(`${ORIGIN}/next`)
    await expect(expectPrivateReports(page, captured, fakeValues(), ORIGIN)).rejects.toThrow(
      `读不到正文，无法核对内容：${API}`,
    )
    expect(captured).toHaveLength(2)
  })
