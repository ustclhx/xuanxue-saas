import { expect, type Page, type Route } from '@playwright/test'
import { test } from './proxy-site.ts'

/**
 * 带令牌的地址不能作为来源交给下一页的统计脚本（features/analytics/referrer-policy.ts、security-headers.ts）。
 * 正式域名经 proxy-site.ts 转到本地；统计主机全部拦截，并另外解析到本机的无效端口，漏拦时也到不了真实服务。
 * 每份文档都记下 `document.referrer`（Plausible 脚本的 `r` 就取它）；冒烟配置按生产值输出 Plausible 时，
 * 脚本换成字段相同的替身，连同我们传入的地址一起核对。
 * 合并前冒烟只跑「重置密码页水合前离开」（token-referrer.spec.ts），其余在每周全量（token-referrer-nightly.spec.ts）。
 */

export const TOKEN = 'FAKETOKEN0000000000AA'
const INVITATION = '01900000-0000-7000-8000-00000000fa4e'
const REFERRERS = 'e2e-referrers'
// 与 script.manual.js 相同的字段：n 事件名、u 我们传入的地址、r 脚本自己读的来源、p 属性
const PLAUSIBLE = `(() => {
  const send = (n, o) => fetch('https://stats.ganjiday.com/api/event', { method: 'POST', body: JSON.stringify({ n, u: o.u, r: document.referrer, p: o.props }) })
  const q = (window.plausible && window.plausible.q) || []
  window.plausible = send
  for (const args of q) send(...args)
})()`

test.use({
  launchOptions: {
    args: [
      `--host-resolver-rules=${[
        'arcanumber.com',
        'ganjiday.com',
        '*.ganjiday.com',
        'pvuv.ai',
        '*.pvuv.ai',
        'cloudflareinsights.com',
        '*.cloudflareinsights.com',
      ]
        .map((host) => `MAP ${host} 127.0.0.1:9`)
        .join(',')}`,
    ],
  },
})

export async function setup(page: Page) {
  const reports: string[] = []
  const context = page.context()
  await context.addInitScript((key) => {
    if (window !== window.top) return
    const kept = JSON.parse(sessionStorage.getItem(key) ?? '[]')
    sessionStorage.setItem(key, JSON.stringify([...kept, document.referrer]))
  }, REFERRERS)
  await context.route(/pvuv\.ai|cloudflareinsights\.com|stats\.ganjiday\.com/, (route) => {
    const request = route.request()
    if (request.url().startsWith('https://stats.ganjiday.com/js/'))
      return route.fulfill({ contentType: 'text/javascript', body: PLAUSIBLE })
    if (request.method() !== 'POST') return route.abort()
    reports.push(request.postData() ?? '')
    return route.fulfill({ status: 202, headers: { 'access-control-allow-origin': '*' } })
  })
  /** 本标签每份文档的来源，按打开顺序 */
  const referrers = (): Promise<string[]> =>
    page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) ?? '[]'), REFERRERS)
  return { reports, referrers }
}

export const hydrated = (page: Page) =>
  page.waitForFunction(() => document.documentElement.dataset.hydrated !== undefined, undefined, {
    timeout: 60_000,
  })

/** 站内跳转 */
export async function navigate(page: Page, href: string) {
  await page.evaluate(
    (to) =>
      (
        window as unknown as { __TSR_ROUTER__: { navigate(o: { href: string }): Promise<void> } }
      ).__TSR_ROUTER__.navigate({ href: to }),
    href,
  )
  await page.waitForURL((url) => `${url.pathname}${url.search}` === href, { waitUntil: 'commit' })
}

/** 整页离开（与点普通链接相同，来源按当时的策略） */
export async function leave(page: Page, href = '/privacy') {
  await page.evaluate((to) => {
    const link = document.createElement('a')
    link.href = to
    document.body.append(link)
    link.click()
  }, href)
  await page.waitForURL(`**${href}`, { waitUntil: 'commit' })
}

/**
 * 这份文档停在水合之前：脚本全部不加载。预渲染页对任何查询串返回同一份 HTML（features/site/static-pages.ts），
 * 本地 dev 则按完整地址渲染，所以正文取不带查询串的 HTML，响应头用真实地址的那份。返回恢复函数。
 */
export async function serveUnhydrated(page: Page, address: string) {
  const { origin, href, pathname } = new URL(address)
  const document = async (route: Route) => {
    if (route.request().resourceType() !== 'document') return route.fallback()
    const local = async (search: string) => {
      const base = new URL(test.info().project.use.baseURL ?? '')
      const site = origin.includes('ganjiday') ? 'east' : 'west'
      return route.fetch({
        url: `${base.origin}${pathname}${search}`,
        headers: { ...route.request().headers(), host: `${site}.localhost:${base.port}` },
      })
    }
    const [asked, prerendered] = await Promise.all([local(new URL(href).search), local('')])
    const body = (await prerendered.text()).replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    if (new URL(href).search) expect(body).not.toContain(TOKEN)
    await route.fulfill({
      status: 200,
      headers: { ...asked.headers(), 'x-e2e-proxied': '1' },
      body,
    })
  }
  await page.route(href, document)
  return () => page.unroute(href, document)
}

export const ADDRESSES = {
  reset: `/reset-password?token=${TOKEN}`,
  localized: `/zh-hant/reset-password?token=${TOKEN}`,
  invitation: `/accept-invitation?id=${INVITATION}`,
  nested: `/login?redirect=${encodeURIComponent(`/accept-invitation?id=${INVITATION}`)}`,
  unlock: `/numerology-calculator?unlock=${TOKEN}`,
  share: `/s/sample/${TOKEN}`,
} as const

/** 任何来源与上报里都没有令牌 */
export function expectClean(values: readonly string[]) {
  const text = decodeURIComponent(values.join('\n'))
  expect(text).not.toContain(TOKEN)
  expect(text).not.toContain(INVITATION)
}

export { expect, test }
