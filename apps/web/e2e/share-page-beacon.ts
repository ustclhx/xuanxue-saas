import { readFileSync } from 'node:fs'
import { expect, type Page, type Route } from '@playwright/test'
import { test } from './proxy-site.ts'

/**
 * 普通页刷新后站内后退到分享页（features/analytics/head.ts）：Cloudflare 统计脚本不论还在下载、已启动，还是页面尚未水合，
 * 都不能带着分享令牌初始化或上报；分享页随后整页重新加载一次。
 * 正式域名经 proxy-site.ts 转到本地，两个正式域名与统计主机另外解析到本机的无效端口，漏转时也到不了真实站点。
 * 各情形放在哪一套里跑：水合前后退进合并前冒烟（share-page-beacon.spec.ts），其余两条在夜间全量（share-page-beacon-nightly.spec.ts）。
 * E2E_CF_BEACON 指向真实 beacon.min.js 的本地副本时用它代替替身（不入库，改守门代码后手工核对用）。
 */

const TOKEN = 'FAKESHARETOKEN0000000000AA'
const SHARE = `/s/sample/${TOKEN}`
const SENT = 'e2e-beacon-sent'
// 与 beacon.min.js 2026.10.1 的入口相同：配置从自己的标签读回、写进全局变量，启动与每次上报前都再读全局变量
const STUB = `(() => {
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

function gate() {
  let open = () => {}
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { open, opened }
}

async function setup(page: Page) {
  const reports: string[] = []
  const script = { requests: 0, hold: undefined as Promise<void> | undefined }
  const context = page.context()
  await context.addInitScript((key) => {
    // 每加载一份分享页文档记一次，连同它的来源：重载时浏览器把当前地址当来源，Plausible 会读走（开发模式会把首次 effect 跑两遍，连发的重载请求只有最后一个生效，所以数文档不数请求）
    if (location.pathname.startsWith('/s/'))
      sessionStorage.setItem(
        key,
        `${sessionStorage.getItem(key) ?? ''}share-document ${document.referrer}\n`,
      )
    Navigator.prototype.sendBeacon = (_url, data) => {
      const save = (text: string) =>
        sessionStorage.setItem(key, `${sessionStorage.getItem(key) ?? ''}${text}\n`)
      if (data instanceof Blob) {
        const url = URL.createObjectURL(data)
        const request = new XMLHttpRequest()
        request.open('GET', url, false)
        request.send()
        save(request.responseText)
      } else save(String(data))
      return true
    }
    // 整页重载挂起时 Playwright 不能再往页面里执行代码：由页面自己在后退 1 秒后触发一次「页面隐藏」上报并留下标记
    addEventListener('popstate', () => {
      console.log('e2e-popstate')
      setTimeout(() => {
        const share = location.pathname.startsWith('/s/')
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
        document.dispatchEvent(new Event('visibilitychange'))
        Reflect.deleteProperty(document, 'visibilityState')
        sessionStorage.setItem(key, `${sessionStorage.getItem(key) ?? ''}gap-hidden:${share}\n`)
      }, 1000)
    })
  }, SENT)
  await context.route(/pvuv\.ai|stats\.ganjiday\.com/, (route) => {
    reports.push(`${route.request().url()} ${route.request().postData() ?? ''}`)
    return route.abort()
  })
  await context.route('https://cloudflareinsights.com/**', (route) => {
    reports.push(route.request().postData() ?? '')
    return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } })
  })
  const copy = process.env.E2E_CF_BEACON
  await context.route('https://static.cloudflareinsights.com/**', async (route) => {
    script.requests += 1
    await script.hold
    await route
      .fulfill({ contentType: 'text/javascript', body: copy ? readFileSync(copy, 'utf8') : STUB })
      .catch(() => {})
  })
  /** 全部上报：页面隐藏时的那部分写在本标签的 sessionStorage */
  const stored = (): Promise<string> =>
    page
      .evaluate((key) => sessionStorage.getItem(key) ?? '', SENT)
      // 正好赶上整页重载换文档时再读一次
      .catch((error: unknown) => {
        if (String(error).includes('Execution context was destroyed')) return stored()
        throw error
      })
  const all = async () => {
    const kept = await stored()
    return `${reports.join('\n')}\n${kept}`
  }
  return { script, all }
}

const hydrated = (page: Page) =>
  page.waitForFunction(() => document.documentElement.dataset.hydrated !== undefined, undefined, {
    timeout: 60_000,
  })
/** 触发一次「页面隐藏」上报 */
const hide = (page: Page) =>
  page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    Reflect.deleteProperty(document, 'visibilityState')
  })

/** 站内跳转，等分享页内容离场 */
async function navigate(page: Page, href: string) {
  await page.evaluate(
    (to) =>
      (
        window as unknown as { __TSR_ROUTER__: { navigate(o: { href: string }): Promise<void> } }
      ).__TSR_ROUTER__.navigate({ href: to }),
    href,
  )
  await page.waitForURL(`**${href}`, { waitUntil: 'commit' })
  await expect(page.locator('[data-share-page]')).toHaveCount(0, { timeout: 30_000 })
}

/** 站内回到分享页都要求同一份历史：先从分享页站内跳到别的页面，刷新它（新文档），再后退 */
export const BEACON_CASES = {
  /** 水合要等 defer 脚本：脚本还在下载时只能在水合前后退 */
  beforeHydration: { name: '刷新后水合前后退，脚本还在下载', first: '/pricing', back: -1 },
  /** 登录页不带统计脚本，水合后站内到定价页才插入 */
  insertedLate: { name: '水合后才插入的脚本还在下载', first: '/login', back: -2 },
  started: { name: '脚本已启动', first: '/pricing', back: -1 },
} as const

/** 在用例文件顶层调用：登记一条用例并设好浏览器启动参数 */
export function sharePageBeaconTests(...cases: (keyof typeof BEACON_CASES)[]) {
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
  for (const key of cases) {
    const { name, first, back } = BEACON_CASES[key]
    test(`后退到分享页，${name}：不带令牌初始化或上报，分享页整页重载一次`, async ({
      page,
      proxySite,
    }) => {
      test.setTimeout(100_000)
      const origin = 'https://arcanumber.com'
      const unproxied: string[] = []
      await proxySite('arcanumber.com', unproxied)
      const { script, all } = await setup(page)
      await page.goto(`${origin}${SHARE}`)
      await hydrated(page)
      await navigate(page, first)
      expect(script.requests).toBe(0)

      const download = gate()
      const late = key !== 'started'
      if (late) script.hold = download.opened
      await page.reload({ waitUntil: 'commit' })
      if (first === '/login') {
        await hydrated(page)
        await navigate(page, '/pricing')
      }
      await expect.poll(() => script.requests, { timeout: 30_000 }).toBe(1)
      if (!late) {
        await hydrated(page)
        await expect.poll(all).toContain('/pricing')
      }

      // 拦住分享页的整页重载，停在「已后退、新文档还没到」的空档
      const reload = gate()
      await page.route(`${origin}${SHARE}`, async (route: Route) => {
        if (route.request().resourceType() === 'document') await reload.opened
        await route.fallback()
      })
      const popped = page.waitForEvent('console', (message) => message.text() === 'e2e-popstate')
      await page.evaluate((delta) => history.go(delta), back)
      await popped
      download.open()
      await page.waitForTimeout(2500)
      reload.open()
      await expect.poll(all).toContain('gap-hidden:true')
      expect(await all()).not.toContain(TOKEN)
      // 打开时一份，重载一份
      const documents = async () => (await all()).match(/share-document/g)?.length
      await expect.poll(documents, { timeout: 30_000 }).toBe(2)
      await expect(page.locator('[data-share-page]')).toBeVisible({ timeout: 30_000 })
      await hydrated(page)
      await page.waitForTimeout(1000)
      await hide(page)
      expect(await documents()).toBe(2)
      expect(await page.evaluate(() => '__cfBeacon' in window)).toBe(false)
      await expect(page.locator('script[data-cf-beacon]')).toHaveCount(0)
      expect(await all()).not.toContain(TOKEN)

      // 整页打开普通页面：脚本照常一个、照常上报，来源不含令牌
      script.hold = undefined
      const before = script.requests
      const html = await (await page.goto(`${origin}/privacy`))?.text()
      expect(html?.match(/data-cf-beacon/g)).toHaveLength(1)
      await expect.poll(all).toContain('/privacy')
      expect(script.requests).toBe(before + 1)
      expect(await all()).not.toContain(TOKEN)
      expect(unproxied, '站点请求必须经本地代理，不能直连生产').toEqual([])
    })
  }
}
