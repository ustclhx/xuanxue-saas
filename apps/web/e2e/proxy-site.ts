import { test as base, type Page, type Route } from '@playwright/test'

/**
 * 把正式域名（arcanumber.com / ganjiday.com）的请求转给本地 dev 服务器上对应的 `<站点>.localhost`，
 * 用于只在正式域名上出现的行为（pvuv、Plausible 多站映射、Cloudflare beacon），见 pvuv-privacy.spec.ts、hydration.spec.ts。
 */
const PROXIED = 'x-e2e-proxied'
/** 用例自己应答正式域名的请求时带上，表示没有直连 */
export const LOCAL_ANSWER = { [PROXIED]: '1' }

export const LOCAL_SITE: Record<string, string> = {
  'arcanumber.com': 'west',
  'ganjiday.com': 'east',
}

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

/**
 * 把正式域名的请求转给本地 `<站点>.localhost`。浏览器跟随被 fulfill 的 3xx 时，后续请求不会再进入路由（会直连线上站点），
 * 所以页面导航的跳转改由一段本地 HTML 执行 `location.replace`，资源请求在服务端跟随；
 * 每个响应带标记头，未经代理的站点响应记进 `unproxied`，由用例断言为空，防止误连生产。
 */
async function routeSite(
  page: Page,
  host: string,
  local: URL,
  unproxied: string[],
  state: { closing: boolean },
) {
  const localHost = `${LOCAL_SITE[host]}.localhost${local.port ? `:${local.port}` : ''}`
  // 浏览器上下文层兜底：没有被页面代理接住的正式域名请求一律中断，任何时刻都不直连正式站点。
  // 已由页面代理应答的请求交到这里时 abort 报「already handled」，忽略即可
  await page.context().route(`https://${host}/**`, (route) => route.abort().catch(() => {}))
  await page.route(`https://${host}/**`, async (route) => {
    // 用例已进入收尾：不再转发，直接中断（请求不会落到浏览器网络、连正式站点）
    const stop = () => route.abort().catch(() => {})
    if (state.closing) return stop()
    try {
      await proxy(route)
    } catch (error) {
      // 收尾关闭页面后，在途的 route.fetch / route.fulfill 会报「Test ended」「Target closed」等，丢弃；收尾前的错误照常失败
      if (state.closing) return stop()
      throw error
    }
  })
  async function proxy(route: Route) {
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
    // read ECONNRESET；2026-12-23 整套冒烟里 1 次 socket hang up，是同一种断连的另一种报错）：
    // 只对这种连接被对方断开的错误再取一次，其余错误照常失败
    const response = await fetchLocal().catch((error: unknown) => {
      if (error instanceof Error && /ECONNRESET|socket hang up/.test(error.message))
        return fetchLocal()
      throw error
    })
    const headers: Record<string, string> = { ...response.headers(), [PROXIED]: '1' }
    const location = headers.location
    if (document && location && response.status() >= 300 && response.status() < 400) {
      const target = new URL(location.replace(/^https?:\/\/[^/]+/, ''), `https://${host}`).href
      await route.fulfill({
        status: 200,
        // 真实的 3xx 按它自己的来源策略跳转，模拟页同样带上，否则跳转页会把完整地址当来源
        headers: {
          'content-type': 'text/html',
          [PROXIED]: '1',
          'referrer-policy': headers['referrer-policy'] ?? '',
        },
        body: `<!doctype html><script>location.replace(${JSON.stringify(target)})</script>`,
      })
      return
    }
    if (state.closing) return route.abort().catch(() => {})
    await route.fulfill({ response, headers })
  }
  page.on('response', (response) => {
    if (new URL(response.url()).host === host && !response.headers()[PROXIED])
      unproxied.push(response.url())
  })
}

/**
 * 代理只经这里的 test 提供（夹具 `proxySite(host, unproxied)`），不导出裸函数。页面的后台请求（服务端函数、统计脚本）
 * 在断言结束时可能还在代理里，用例收尾后它们的 route.fetch / route.fulfill 会报「Test ended」
 * 「Fetch response has been disposed」，把已通过的用例判成失败。所以收尾时先标记「收尾中」（代理回调不再转发、
 * 直接中断，在途回调的报错丢弃），再关闭页面，页面不再发请求后才撤路由；全程不会有请求落到浏览器网络连正式站点。
 */
export const test = base.extend<{
  proxySite: (host: string, unproxied: string[]) => Promise<void>
}>({
  proxySite: async ({ page, baseURL }, use) => {
    const local = new URL(baseURL ?? 'http://localhost:3000')
    const state = { closing: false }
    await use((host, unproxied) => routeSite(page, host, local, unproxied, state))
    state.closing = true
    // 页面路由随页面关闭一起失效；在途回调此后的报错由 closing 标记丢弃
    await page.close()
    await page.context().unrouteAll({ behavior: 'ignoreErrors' })
  },
})
