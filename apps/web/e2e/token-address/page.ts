import { readFileSync } from 'node:fs'
import { expect, type Page, type Route } from '@playwright/test'
import { hydrated } from '../fixtures.ts'
import { LOCAL_ANSWER, LOCAL_SITE, test as proxied } from '../proxy-site.ts'
import { closeStatsOutlet, STATS_BROWSER_ARGS, settleStatsReports } from '../stats-outlet.ts'

/**
 * 带令牌的地址（分享页、重置密码、邀请、解锁回跳等）不进第三方统计、也不作为来源交给下一页（docs/analytics.md「带令牌的地址」）
 * 两份用例的公共步骤：合并前冒烟 token-address-smoke.spec.ts，夜间 token-address.spec.ts。
 * 统计只在正式域名输出，正式域名经 proxy-site.ts 转到本地。上报没有出口、只记录（stats-outlet.ts），几家的脚本换成替身，
 * 站点与统计主机另外解析到本机的无效端口，漏拦时也到不了真实服务。
 * E2E_CF_BEACON 指向真实 beacon.min.js 的本地副本时用它代替替身（不入库，改守门代码后手工核对用）。
 */

export const WEST = 'https://arcanumber.com'
export const EAST = 'https://ganjiday.com'
export const TOKEN = 'FAKESHARETOKEN0000000000AA'
const INVITATION = '01900000-0000-7000-8000-00000000fa4e'
export const SHARE = `/s/sample/${TOKEN}`
export const RESET = `/reset-password?token=${TOKEN}`
export const INVITE = `/accept-invitation?id=${INVITATION}`
export const NESTED = `/login?redirect=${encodeURIComponent(INVITE)}`
export const UNLOCK = `/numerology-calculator?unlock=${TOKEN}`

/** 任何来源与上报里都没有令牌与邀请 id（含编码写法） */
export function expectClean(text: string) {
  const plain = decodeURIComponent(text)
  expect(plain).not.toContain(TOKEN)
  expect(plain).not.toContain(INVITATION)
}

// 与 beacon.min.js 2026.10.1 的入口相同：配置从自己的标签读回、写进全局变量，启动与每次上报前都再读全局变量
const BEACON = `(() => {
  const s = document.currentScript
  if (window.__cfBeacon && window.__cfBeacon.load === 'single') return
  window.__cfBeacon = Object.assign({ load: 'single' }, JSON.parse(s.getAttribute('data-cf-beacon')), window.__cfBeacon)
  if (!window.__cfBeacon || !window.__cfBeacon.token) return
  const body = () => JSON.stringify({ location: location.href, referrer: document.referrer })
  const load = () => { if (window.__cfBeacon) fetch('https://cloudflareinsights.com/cdn-cgi/rum', { method: 'POST', body: body() }) }
  document.readyState === 'complete' ? load() : addEventListener('load', load)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && window.__cfBeacon) navigator.sendBeacon('https://cloudflareinsights.com/cdn-cgi/rum', body())
  })
})()`
// 与 clarity-js 0.8.78 相同（2026-12-24 核对源码 core/history.ts、data/upload.ts、clarity.ts、queue.ts）：自己监听 popstate、
// 包住 history，地址一变先停止并用 sendBeacon 发完上一页，250 毫秒后自己按新地址重新开始；运行中持续用 XHR 上报，带当时的地址与来源，
// 没有回音的记录留在 pending。window.clarity 停止时换成排队函数，重启时先开始采集、再换回来
const CLARITY = `(() => {
  const url = 'https://e.clarity.ms/collect'
  const body = (kind) => JSON.stringify({ clarity: kind, at: location.href, ref: document.referrer })
  const state = window.__clarityState = { active: false, pending: 0 }
  let current, timer
  const upload = (kind) => {
    state.pending += 1
    const xhr = new XMLHttpRequest()
    xhr.open('POST', url, true)
    xhr.onreadystatechange = () => { if (xhr.readyState === 4 && state.pending) state.pending -= 1 }
    xhr.send(body(kind))
  }
  const run = () => {
    const q = (window.clarity && window.clarity.q) || []
    window.clarity = (method) => ({ start, stop })[method]()
    window.clarity.v = '0.8.78'
    while (q.length) window.clarity(...q.shift())
  }
  const start = () => {
    if (state.active) return
    state.active = true
    current = location.href
    upload('start')
    timer = setInterval(upload, 200, 'more')
  }
  const stop = () => {
    if (!state.active) return
    clearInterval(timer)
    navigator.sendBeacon(url, body('stop'))
    state.pending = 0
    state.active = false
    window.clarity = function () { (window.clarity.q = window.clarity.q || []).push(arguments) }
  }
  const compute = () => {
    if (!state.active || current === location.href) return
    stop()
    setTimeout(() => { start(); run() }, 250)
  }
  addEventListener('popstate', compute)
  for (const method of ['pushState', 'replaceState']) {
    const original = history[method]
    history[method] = function () { original.apply(this, arguments); compute() }
  }
  window.clarity = window.clarity || function () { (window.clarity.q = window.clarity.q || []).push(arguments) }
  window.clarity('start')
  run()
})()`
// 与 script.manual.js 相同的字段：n 事件名、u 我们传入的地址、r 脚本自己读的来源、p 属性
const PLAUSIBLE = `(() => {
  const send = (n, o) => fetch('https://stats.ganjiday.com/api/event', { method: 'POST', body: JSON.stringify({ n, u: o.u, r: document.referrer, p: o.props }) })
  const q = (window.plausible && window.plausible.q) || []
  window.plausible = send
  for (const args of q) send(...args)
})()`

/** 正式域名已接到本地；用例结束时核对没有站点请求漏出去 */
export const test = proxied.extend<{ localSites: undefined }>({
  localSites: [
    async ({ proxySite }, use) => {
      const unproxied: string[] = []
      for (const host of Object.keys(LOCAL_SITE)) await proxySite(host, unproxied)
      await use(undefined)
      expect(unproxied, '站点请求必须经本地代理，不能直连生产').toEqual([])
    },
    { auto: true },
  ],
})

test.use({
  launchOptions: {
    args: STATS_BROWSER_ARGS.map((arg) =>
      arg.startsWith('--host-resolver-rules=')
        ? `${arg},${['arcanumber.com', 'ganjiday.com', '*.ganjiday.com', '*.clarity.ms']
            .map((host) => `MAP ${host} 127.0.0.1:9`)
            .join(',')}`
        : arg,
    ),
  },
})

export function gate() {
  let open = () => {}
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { open, opened }
}

export async function setup(page: Page) {
  const reports: string[] = []
  const script = { requests: 0, hold: undefined as Promise<void> | undefined }
  const clarity = { requests: 0, hold: undefined as Promise<void> | undefined }
  const context = page.context()
  await closeStatsOutlet(context, ({ body }) => reports.push(body), 'clarity\\.ms')
  await context.addInitScript(() => {
    addEventListener('popstate', () => console.log('e2e-popstate'))
  })
  await context.route('https://www.clarity.ms/tag/**', async (route) => {
    clarity.requests += 1
    await clarity.hold
    await route.fulfill({ contentType: 'text/javascript', body: CLARITY }).catch(() => {})
  })
  await context.route('https://stats.ganjiday.com/js/**', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: PLAUSIBLE }),
  )
  // pvuv 另有用例（pvuv-privacy.spec.ts），这里不运行它
  await context.route('https://www.pvuv.ai/f.js*', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: '' }),
  )
  const copy = process.env.E2E_CF_BEACON
  await context.route('https://static.cloudflareinsights.com/**', async (route) => {
    script.requests += 1
    await script.hold
    // 文档已经换掉时请求被浏览器取消，忽略
    await route
      .fulfill({ contentType: 'text/javascript', body: copy ? readFileSync(copy, 'utf8') : BEACON })
      .catch(() => {})
  })
  /** 全部上报，含离页时发出的 */
  const all = async () => {
    await settleStatsReports(context)
    return reports.join('\n')
  }
  return { script, clarity, all }
}

/** 拦住本站脚本直到 opened：应用代码没有机会运行，页面停在水合前（统计脚本都带 defer 或 async，拦它们挡不住水合） */
export const holdHydration = (page: Page, opened: Promise<void>) =>
  page.route(
    (url) => url.origin === WEST,
    async (route) => {
      if (route.request().resourceType() === 'script') await opened
      // 文档已经换掉时请求被浏览器取消，忽略
      await route.fallback().catch(() => {})
    },
  )

/** 触发一次「页面隐藏」上报 */
export const hide = (page: Page) =>
  page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    Reflect.deleteProperty(document, 'visibilityState')
  })

/** 走真实路由的站内跳转 */
export const navigate = (page: Page, href: string) =>
  page.evaluate(
    (to) =>
      (
        window as unknown as { __TSR_ROUTER__: { navigate(o: { href: string }): Promise<void> } }
      ).__TSR_ROUTER__.navigate({ href: to }),
    href,
  )

/** 站内跳到定价页，等内容出现 */
export async function navigateToPricing(page: Page) {
  await navigate(page, '/pricing')
  await page.waitForURL('**/pricing', { waitUntil: 'commit' })
  await expect(page.locator('[data-share-page]')).toHaveCount(0, { timeout: 30_000 })
}

/** 给当前这份文档做记号：之后 sameDocument 仍为 true，就说明没有整页重载过 */
export const markDocument = (page: Page) =>
  page.evaluate(() => {
    ;(window as Window & { e2eDocument?: boolean }).e2eDocument = true
  })
export const sameDocument = (page: Page) =>
  page.evaluate(() => Boolean((window as Window & { e2eDocument?: boolean }).e2eDocument))

/** 不经浏览器地址，直接向本地服务要正式域名的某个地址 */
function fetchLocal(route: Route, origin: string, path: string) {
  const base = new URL(test.info().project.use.baseURL ?? '')
  const site = LOCAL_SITE[new URL(origin).host]
  return route.fetch({
    url: `${base.origin}${path}`,
    headers: { ...route.request().headers(), host: `${site}.localhost:${base.port}` },
  })
}

/**
 * 预渲染页对任何查询串返回同一份 HTML（features/site/static-pages.ts），开发服务器则按完整地址渲染：
 * 正文取不带查询串的那份，响应头用真实地址的那份。`unhydrated` 时去掉全部脚本，这份文档停在水合之前。返回恢复函数。
 */
export async function servePrerendered(page: Page, address: string, { unhydrated = false } = {}) {
  const { origin, href, pathname, search } = new URL(address)
  const document = async (route: Route) => {
    if (route.request().resourceType() !== 'document') return route.fallback()
    const [asked, prerendered] = await Promise.all([
      fetchLocal(route, origin, `${pathname}${search}`),
      fetchLocal(route, origin, pathname),
    ])
    const html = await prerendered.text()
    if (search) expect(html).not.toContain(TOKEN)
    await route.fulfill({
      status: 200,
      headers: { ...asked.headers(), ...LOCAL_ANSWER },
      body: unhydrated ? html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '') : html,
    })
  }
  await page.route(href, document)
  return () => page.unroute(href, document)
}

/** 整页离开（与点普通链接相同），返回下一页读到的来源 */
export async function leave(page: Page, href: string) {
  await page.evaluate((to) => {
    const link = document.createElement('a')
    link.href = to
    document.body.append(link)
    link.click()
  }, href)
  await page.waitForURL(`**${href}`, { waitUntil: 'commit' })
  return page.evaluate(() => document.referrer)
}

export { expect, hydrated, LOCAL_ANSWER }
