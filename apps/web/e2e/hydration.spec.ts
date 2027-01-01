import { expect, type Page } from '@playwright/test'
import { mainToolHref, toolHref } from '../src/features/tools/tool-href.ts'
import {
  collectHydrationErrors,
  HYDRATION_ERROR_CODES,
  isHydrationError,
} from './hydration-errors.ts'
import { test } from './proxy-site.ts'

/**
 * 首页与主工具页水合不报错（React 全部水合相关错误码与开发版消息，见 hydration-errors.ts）。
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

const THIRD_PARTY = /static\.cloudflareinsights\.com|stats\.ganjiday\.com|plausible|pvuv\.ai/

let unproxied: string[] = []
test.beforeEach(() => {
  unproxied = []
})

async function visit(page: Page, url: string) {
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
}

for (const [host, locale, site] of PAGES)
  test(`首页与主工具页水合无报错（${host} ${locale}）`, async ({ page, proxySite }) => {
    await page.route(THIRD_PARTY, (route) => route.abort())
    await proxySite(host, unproxied)
    const errors = collectHydrationErrors(page)
    // 人机验证脚本只在登录、注册、找回密码页提前下载（auth-verify-wait.spec.ts）
    const verification: string[] = []
    page.on('request', (request) => {
      if (request.url().includes('challenges.cloudflare.com')) verification.push(request.url())
    })
    for (const path of new Set([toolHref('/', locale), mainToolHref(locale, site)])) {
      const url = `https://${host}${path}`
      await visit(page, url)
      expect(errors, decodeURI(url)).toEqual([])
    }
    expect(verification, '首页与工具页不联系人机验证服务').toEqual([])
    expect(unproxied, '站点请求必须经本地代理，不能直连生产').toEqual([])
  })

// 过滤自检：每个水合错误码与开发版消息都判为失败，常见的无关报错不误判；
// 再在空白页上分别经控制台与未捕获异常各送一遍，确认两个监听都收得到
const SAMPLES = [
  ...HYDRATION_ERROR_CODES.map(
    (code) =>
      `Minified React error #${code}; visit https://react.dev/errors/${code}?args[]=HTML&args[]= for the full message`,
  ),
  "Hydration failed because the server rendered HTML didn't match the client. As a result this tree will be regenerated on the client.",
  'There was an error while hydrating but React was able to recover by instead client rendering the entire root.',
  'There was an error while hydrating but React was able to recover by instead client rendering from the nearest Suspense boundary.',
  "A tree hydrated but some attributes of the server rendered HTML didn't match the client properties. This won't be patched up.",
  'Text content does not match server-rendered HTML.',
  'This Suspense boundary received an update before it finished hydrating.',
  'The server could not finish this Suspense boundary, likely due to an error during server rendering. Switched to client rendering.',
  'This root received an early update, before anything was able hydrate. Switched the entire root to client rendering.',
  'In HTML, <div> cannot be a descendant of <p>.\nThis will cause a hydration error.',
]
const UNRELATED = [
  'Failed to load resource: net::ERR_CONNECTION_CLOSED',
  'Error: This library called use() to suspend in a previous render but did not call use() when it finished.\n    at hydrateRoot (react-dom_client.js:1:1)',
]

test('水合错误过滤：全部水合错误码与消息判为失败，无关报错不误判', async ({ page }) => {
  for (const text of SAMPLES) expect(isHydrationError(text), text).toBe(true)
  for (const text of UNRELATED) expect(isHydrationError(text), text).toBe(false)
  const errors = collectHydrationErrors(page)
  await page.setContent('<!doctype html><title>hydration filter</title>')
  await page.evaluate(
    (messages) => {
      for (const message of messages) {
        console.error(message)
        setTimeout(() => {
          throw new Error(message)
        })
      }
    },
    [...SAMPLES, ...UNRELATED],
  )
  await expect.poll(() => errors.length).toBe(SAMPLES.length * 2)
  await page.waitForTimeout(200)
  expect(errors.filter((text) => text.startsWith('console: '))).toHaveLength(SAMPLES.length)
  expect(errors.filter((text) => text.startsWith('pageerror: '))).toHaveLength(SAMPLES.length)
})
