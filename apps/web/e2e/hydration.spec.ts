import { expect, type Page, test } from '@playwright/test'
import { mainToolHref, toolHref } from '../src/features/tools/tool-href.ts'
import { proxySite } from './proxy-site.ts'

/**
 * 首页与主工具页水合不报错（React #418 / #423 / #425，开发模式的 Hydration failed / didn't match）。
 * 头部脚本在正式域名上才完整：Plausible 多站映射、pvuv 配置与 Cloudflare beacon 都只在已登记的域名输出，
 * 这些脚本与根布局的内联脚本前后相邻时才暴露过水合不一致（日语页没有字体脚本，空脚本与客户端的页头菜单空脚本被路由去重）。
 * 所以浏览器访问 `https://<正式域名>`，由 proxy-site.ts 转给本地 dev 服务器；冒烟配置按生产值设 PLAUSIBLE_* 与 PVUV_SITES。
 * 第三方统计脚本一律拦截，不向真实服务发请求。
 */
const PAGES: readonly (readonly [host: string, locale: string, site: 'east' | 'west'])[] = [
  ['ganjiday.com', 'ja', 'east'],
  ['ganjiday.com', 'ko', 'east'],
  ['ganjiday.com', 'zh-Hant', 'east'],
  ['ganjiday.com', 'zh-Hans', 'east'],
  ['ganjiday.com', 'en', 'east'],
  ['arcanumber.com', 'en', 'west'],
  ['arcanumber.com', 'es', 'west'],
]

// 只看消息首行：开发模式其他告警的调用栈里也有 hydrate 字样
const HYDRATION_ERROR =
  /Minified React error #(418|423|425)\b|Hydration failed|didn't match the client|hydrated but some attributes/i
const firstLine = (text: string) => text.split('\n', 1)[0] ?? ''
const THIRD_PARTY = /static\.cloudflareinsights\.com|stats\.ganjiday\.com|plausible|pvuv\.ai/

let unproxied: string[] = []
test.beforeEach(() => {
  unproxied = []
})

async function hydrationErrors(page: Page, url: string): Promise<string[]> {
  const errors: string[] = []
  page.on('pageerror', (error) => {
    if (HYDRATION_ERROR.test(firstLine(error.message))) errors.push(error.message.slice(0, 300))
  })
  page.on('console', (message) => {
    if (message.type() === 'error' && HYDRATION_ERROR.test(firstLine(message.text())))
      errors.push(message.text().slice(0, 300))
  })
  const response = await page.goto(url, { waitUntil: 'load' })
  expect(response?.status(), url).toBe(200)
  // 水合完成：<main> 挂上 React 节点；之后再留一点时间给恢复性错误上报。
  // 冒烟里第一个访问东方站的用例要等 dev 服务器首次编译该页的模块（CI 超过默认 5 秒），放宽到 30 秒
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const main = document.querySelector('main')
          return !!main && Object.keys(main).some((key) => key.startsWith('__reactFiber'))
        }),
      { timeout: 30_000 },
    )
    .toBe(true)
  await page.waitForTimeout(500)
  return errors
}

for (const [host, locale, site] of PAGES)
  test(`首页与主工具页水合无报错（${host} ${locale}）`, async ({ page, baseURL }) => {
    await page.route(THIRD_PARTY, (route) => route.abort())
    await proxySite(page, host, new URL(baseURL ?? 'http://localhost:3000'), unproxied)
    for (const path of new Set([toolHref('/', locale), mainToolHref(locale, site)])) {
      const url = `https://${host}${path}`
      expect(await hydrationErrors(page, url), decodeURI(url)).toEqual([])
    }
    expect(unproxied, '站点请求必须经本地代理，不能直连生产').toEqual([])
  })
