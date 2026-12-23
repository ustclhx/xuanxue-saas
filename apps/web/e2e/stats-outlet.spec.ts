import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test } from '@playwright/test'
import { closeStatsOutlet, STATS_BROWSER_ARGS, type StatsReport } from './stats-outlet.ts'

/**
 * 线上只读用例的统计出口（stats-outlet.ts）：离页时发的 sendBeacon 与 keepalive 请求也只被记录、没有发出。
 * 用本机服务端按收到的请求计数，不碰线上；不关出口的对照必须收得到，证明计数有效。
 */
test.use({ launchOptions: { args: STATS_BROWSER_ARGS } })

test('统计主机在浏览器里连不上，开着系统代理也一样', async ({ page }) => {
  await expect(page.goto('https://www.pvuv.ai/f.js')).rejects.toThrow('ERR_CONNECTION_REFUSED')
})

for (const closed of [false, true])
  test(
    closed
      ? '关上出口：离页上报逐条记录，服务端一条也收不到'
      : '对照：不关出口时服务端收得到离页上报',
    async ({ page }) => {
      const received: string[] = []
      const server = createServer((request, response) => {
        response.setHeader('access-control-allow-origin', '*')
        if (request.url?.startsWith('/in')) {
          received.push(request.url)
          response.writeHead(204).end()
        } else
          response.setHeader('content-type', 'text/html').end('<!doctype html><title>x</title>')
      }).listen(0)
      try {
        await new Promise((resolve) => server.once('listening', resolve))
        const { port } = server.address() as AddressInfo
        const reports: StatsReport[] = []
        if (closed)
          await closeStatsOutlet(
            page.context(),
            (report) => reports.push(report),
            'stats\\.localhost',
          )
        await page.goto(`http://localhost:${port}/first`)
        await page.evaluate((api) => {
          addEventListener('pagehide', () => {
            navigator.sendBeacon(`${api}?beacon`, 'beacon')
            navigator.sendBeacon(`${api}?blob`, new Blob(['blob']))
            void fetch(`${api}?keepalive`, { method: 'POST', keepalive: true, body: 'keepalive' })
          })
        }, `http://stats.localhost:${port}/in`)
        await page.goto(`http://localhost:${port}/second`)
        const sent = ['beacon', 'blob', 'keepalive']
        if (!closed) {
          await expect.poll(() => received.length).toBe(sent.length)
          return
        }
        await expect.poll(() => reports.map(({ body }) => body).sort()).toEqual(sent)
        const status = await page.evaluate(async (api) => {
          const xhr = new XMLHttpRequest()
          xhr.open('POST', `${api}?xhr`)
          const done = new Promise((resolve) => xhr.addEventListener('load', resolve))
          xhr.send('xhr')
          await done
          return [xhr.status, (await fetch(`${api}?fetch`, { method: 'POST', body: 'fetch' })).ok]
        }, `http://stats.localhost:${port}/in`)
        expect(status).toEqual([204, true])
        await expect.poll(() => reports.length).toBe(5)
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
        await expect
          .poll(() => reports.filter(({ body }) => body === 'leaving').map(({ url }) => url))
          .toEqual(vendors)
        // 留出时间让漏发的请求到达
        await page.waitForTimeout(500)
        expect(received).toEqual([])
      } finally {
        server.closeAllConnections()
        server.close()
      }
    },
  )
