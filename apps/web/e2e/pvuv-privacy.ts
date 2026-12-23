import { randomBytes } from 'node:crypto'
import { expect, type Page, type Request, test } from '@playwright/test'
<<<<<<< HEAD
import { isSharePath } from '@xuanxue/shared/route-path'
=======
import { expectOpenedTab } from './opened-tab.ts'
>>>>>>> origin/main

/**
 * pvuv 上报地址脱敏的端到端场景（本地 e2e/pvuv-privacy.spec.ts 与生产只读 e2e/production/pvuv-privacy.spec.ts 共用）：
 * 加载真实的 f.js，拦截发往上报主机的全部请求并在本地应答（不向真实服务上报），
 * 逐个场景断言请求体与请求地址里没有假令牌、假出生数据。只用假值，不登录、不提交表单。
 */

export const PVUV_API_HOST = 'in.pvuv.ai'

/** 两站各自的 pvuv site（与 apps/web/wrangler.jsonc 的 production PVUV_SITES 相同） */
export const PVUV_SITE_BY_HOST: Readonly<Record<string, string>> = {
  'arcanumber.com': '9WXDSwET',
  'ganjiday.com': 'jphDLWjj',
}

/** f.js 元素（模板实现 features/analytics/pvuv.ts 的 PVUV_SCRIPT_ID）与头部配置（PVUV_CONFIG_ID） */
const FJS = 'script[src*="pvuv.ai/f.js"]'
const CONFIG = '#xuanxue-pvuv'
const SCRIPT = '#xuanxue-pvuv-script'

const FJS_URL = /(^|\/\/)(www\.)?pvuv\.ai\/f\.js\b/

/** 按实际文档计 f.js：请求按 Chromium 的 loaderId（每个提交的文档一个）归集，文档内另记脚本元素的插入次数 */
export interface FjsCounter {
  /** loaderId → 该文档的 f.js 请求次数 */
  readonly requests: ReadonlyMap<string, number>
  /** 当前文档的 loaderId */
  currentDocument(): Promise<string>
}

/**
 * 「任何页面最多加载一份」按文档核对（只算本标签页，不含弹出的新标签页）：客户端跳转留在同一文档里，
 * 整页跳转（站内有些链接本来就是整页加载）提交新文档、重新加载一份是正常的；没有提交的导航（如返回 204）不换文档。
 * 请求按 loaderId 归集，不按「发出过导航请求」分段（那样会把旧文档里的第二份记到新段里）。
 * 复用已下载资源或短暂重复插入不一定产生请求，所以页面里另装一个观察器，记下本文档插入过几次 f.js 元素。
 * 只算主框架：页面里的 iframe（含同源 iframe）加载的 f.js 不算主框架加载，按 Page.getFrameTree 的主框架 ID 过滤，
 * 否则只有 iframe 加载脚本时 DNT / GPC 等「不应加载」的场景会误报。
 * 只支持 Chromium（CDP）；每个用例是新的浏览器上下文。
 */
export async function countFjs(page: Page): Promise<FjsCounter> {
  const requests = new Map<string, number>()
  const cdp = await page.context().newCDPSession(page)
  // 主框架 ID 在同一标签页的整页跳转之间保持不变
  const mainFrame = (await cdp.send('Page.getFrameTree')).frameTree.frame.id
  cdp.on('Network.requestWillBeSent', (event) => {
    if (event.frameId === mainFrame && event.type !== 'Document' && FJS_URL.test(event.request.url))
      requests.set(event.loaderId, (requests.get(event.loaderId) ?? 0) + 1)
  })
  await cdp.send('Network.enable')
  await page.addInitScript(() => {
    const target = window as Window & { __pvuvFjsInserted?: number }
    target.__pvuvFjsInserted = 0
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (node instanceof HTMLScriptElement && /pvuv\.ai\/f\.js/.test(node.src))
            target.__pvuvFjsInserted = (target.__pvuvFjsInserted ?? 0) + 1
    }).observe(document, { childList: true, subtree: true })
  })
  return {
    requests,
    async currentDocument() {
      const { frameTree } = await cdp.send('Page.getFrameTree')
      return frameTree.frame.loaderId
    },
  }
}

/** f.js 请求总数（DNT / GPC 等不应加载的场景断言为 0） */
export const fjsTotal = (counter: FjsCounter) =>
  [...counter.requests.values()].reduce((sum, count) => sum + count, 0)

/** 场景结束时：页面上恰好一个 f.js 元素、本文档只插入过一次；每个文档最多请求一次，当前文档恰好一次 */
export async function expectSingleFjs(page: Page, counter: FjsCounter) {
  await expect(page.locator(FJS)).toHaveCount(1)
  const inserted = await page.evaluate(
    () => (window as Window & { __pvuvFjsInserted?: number }).__pvuvFjsInserted,
  )
  expect(inserted, '当前文档插入 f.js 的次数').toBe(1)
  const perDocument = [...counter.requests.values()]
  expect(Math.max(0, ...perDocument), `每个文档的 f.js 请求次数 ${perDocument.join(',')}`).toBe(1)
  expect(counter.requests.get(await counter.currentDocument()), '当前文档的 f.js 请求次数').toBe(1)
}

/**
 * 敏感页落地：头部没有 pvuv 配置；f.js 由客户端插入，要等水合完成（路由挂到 window 上）再留出分包加载时间，
 * 之后仍没有 f.js 才算证明。
 */
export async function expectNoPvuv(page: Page) {
  await expect(page.locator(CONFIG)).toHaveCount(0)
  await page.waitForFunction(() => '__TSR_ROUTER__' in window, undefined, { timeout: 60_000 })
  await page.waitForTimeout(1_500)
  await expect(page.locator(FJS)).toHaveCount(0)
}

export interface CapturedReport {
  readonly url: string
  readonly type: string
  readonly body: string
}

/**
 * 拦截上报主机：任何类型的请求（fetch、beacon、图片、iframe 等）都记录下来并就地应答 204。
 * 挂在 BrowserContext 上：页面关闭时 f.js 用 sendBeacon 发出的 page_leave、新开的标签页同样经过拦截。
 * 外链点击场景的目标主机（example.com）也在这里就地应答，不访问真实站点。
 */
export async function capturePvuv(page: Page): Promise<CapturedReport[]> {
  const captured: CapturedReport[] = []
  // 整页换页（如应用区守卫转去登录页）会丢掉旧文档的丢弃计数：离开前存进本标签页的 sessionStorage，
  // expectNoDrops 一并核对（同源换页时保留）
  await page.addInitScript((key) => {
    addEventListener('pagehide', () => {
      const counts = (window as Window & { __pvuvDropped?: Record<string, number> }).__pvuvDropped
      if (!counts) return
      const earlier: unknown[] = JSON.parse(sessionStorage.getItem(key) ?? '[]')
      sessionStorage.setItem(key, JSON.stringify([...earlier, { url: location.href, counts }]))
    })
  }, DROPS_KEY)
  await page.context().route('https://example.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><title>x</title>',
    }),
  )
  // 其他统计通道不在这里核对（token-referrer.ts、share-page-beacon.ts），只拦住上报，不把用例的访问计进真实数据
  await page
    .context()
    .route(/^https:\/\/(?:stats\.ganjiday\.com\/api|cloudflareinsights\.com)\//, (route) =>
      route.fulfill({ status: 202, headers: { 'access-control-allow-origin': '*' }, body: '' }),
    )
  await page.context().route(`**://${PVUV_API_HOST}/**`, async (route) => {
    const request = route.request()
    captured.push({
      url: request.url(),
      type: request.resourceType(),
      body: request.postData() ?? '',
    })
    await route.fulfill({ status: 204, body: '' })
  })
  return captured
}

function base64url(text: string) {
  return Buffer.from(text).toString('base64url')
}

/** 本次运行的假值：带随机后缀，避免与页面中已有的文字偶然重合 */
export function fakeValues() {
  const run = Math.random().toString(36).slice(2, 8).toUpperCase()
  const birth = {
    birthDate: '1911-02-03',
    birthTime: '05:06',
    gender: `FAKEGENDER${run}`,
  }
  const share = base64url(JSON.stringify(birth))
  const unlock = `${base64url(
    JSON.stringify({ v: 1, kind: 'numerology', share: birth, returnTo: '/x', exp: 1 }),
  )}.FAKESIG${run}`
  return {
    resetToken: `PVUV-LEAK-TEST-RESET-${run}`,
    inviteId: `00000000-0000-7000-8000-${randomBytes(6).toString('hex')}`,
    shareToken: `PVUV-LEAK-TEST-SHARE-${run}`,
    appToken: `PVUV-LEAK-TEST-APP-${run}`,
    spaToken: `PVUV-LEAK-TEST-SPA-${run}`,
    fullToken: `PVUV-LEAK-TEST-FULL-${run}`,
    birth,
    share,
    unlock,
  }
}

export type FakeValues = ReturnType<typeof fakeValues>

/** 所有不应出现的字符串（原样与 URL 编码两种写法） */
function secrets(fake: FakeValues): string[] {
  const raw = [
    fake.resetToken,
    fake.inviteId,
    fake.shareToken,
    fake.appToken,
    fake.spaToken,
    fake.fullToken,
    fake.share,
    fake.unlock,
    fake.birth.birthDate,
    fake.birth.birthTime,
    fake.birth.gender,
    'unlock=',
    'checkout=',
    '#r=',
  ]
  return [...new Set(raw.flatMap((value) => [value, encodeURIComponent(value)]))]
}

export function expectNoLeak(captured: readonly CapturedReport[], fake: FakeValues) {
  for (const report of captured) {
    const text = `${report.url}\n${report.body}`
    for (const secret of secrets(fake))
      expect(text, `${report.type} ${report.url}`).not.toContain(secret)
    // 只允许 fetch / beacon（ping）发往 /in；其他类型（xhr、image、document 等）或路径说明传输闸被绕过
    expect(['fetch', 'ping'], `${report.type} ${report.url}`).toContain(report.type)
    expect(new URL(report.url).pathname).toBe('/in')
  }
}

/** f.js 事件里的地址字段（与 pvuv-rewrite.ts 的 PVUV_URL_FIELDS 对应） */
const URL_FIELDS = ['u', 'r', 'ft.r', 'p.referrer', 'p.href', 'p.url', 'p.landing_path'] as const
/** 上报地址只允许 utm_* 与批准的固定例外 __pvhp=1（replace-pvuv-with-template D8） */
const KEPT_PARAMS = /^utm_(source|medium|campaign|term|content)$/

function field(event: Record<string, unknown>, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], event)
}

function reportedEvents(captured: readonly CapturedReport[]): Record<string, unknown>[] {
  return captured.flatMap((report) => {
    try {
      const parsed = JSON.parse(report.body) as unknown
      return (Array.isArray(parsed) ? parsed : [parsed]) as Record<string, unknown>[]
    } catch {
      return []
    }
  })
}

/**
 * 逐条核对拦截到的上报（本地与生产只读共用同一规则）：站点标识是当前站点自己的 site；每个地址字段不带片段，
 * 查询参数只有 utm_* 与 __pvhp=1；分享页令牌已折叠为 :token。
 */
export function expectCleanReports(captured: readonly CapturedReport[], origin: string) {
  const site = PVUV_SITE_BY_HOST[new URL(origin).hostname.replace(/^www\./, '')]
  for (const event of reportedEvents(captured)) {
    const where = String(event.e)
    expect(event.s, `${where} 的站点标识`).toBe(site)
    for (const path of URL_FIELDS) {
      const value = field(event, path)
      if (typeof value !== 'string') continue
      expect(value, `${where}.${path} 带片段`).not.toContain('#')
      const url = new URL(value, 'http://relative.invalid')
      for (const [name, param] of url.searchParams)
        if (name !== '__pvhp' || param !== '1')
          expect(name, `${where}.${path} 带查询参数 ${name}`).toMatch(KEPT_PARAMS)
      expect(url.pathname, `${where}.${path} 分享页令牌未折叠`).not.toMatch(
        /\/s\/[^/]+\/(?!:token$)/,
      )
    }
  }
}

/** 从页面事件中取出所有地址字段，用于确认场景确实产生了上报（避免空跑通过） */
export function reportedAddresses(captured: readonly CapturedReport[]): string[] {
  const out: string[] = []
  for (const report of captured) {
    let parsed: unknown
    try {
      parsed = JSON.parse(report.body)
    } catch {
      continue
    }
    for (const event of Array.isArray(parsed) ? parsed : [parsed]) {
      const { u, r } = (event ?? {}) as { u?: string; r?: string }
      if (u) out.push(u)
      if (r) out.push(r)
    }
  }
  return out
}

/**
 * f.js 的页面浏览经短暂延迟才发出：等到某路径的 pageview 已被拦截，再做下一步跳转。
 * since：只看第 since 条之后新拦截的上报（同一路径前面已经报过时，避免旧上报满足等待）。
 */
export async function waitForPageview(
  captured: readonly CapturedReport[],
  pathname: string,
  since = 0,
) {
  await expect
    .poll(
      () =>
        captured.slice(since).some((report) => {
          try {
            const parsed: unknown = JSON.parse(report.body)
            return (Array.isArray(parsed) ? parsed : [parsed]).some(
              (event: { e?: string; u?: string }) =>
                event?.e === 'pageview' &&
                typeof event.u === 'string' &&
                new URL(event.u).pathname === pathname,
            )
          } catch {
            return false
          }
        }),
      { timeout: 20_000 },
    )
    .toBe(true)
}

/**
 * 本地丢弃计数（features/analytics/pvuv-transport.ts）：正常场景下应全为 0，否则说明统计在悄悄变少。
 * 计数对象在第一次丢弃时才创建，不存在即表示没有任何丢弃；旧版本（没有传输闸）同样不存在。
 */
export async function expectNoDrops(page: Page) {
  const { counts, earlier } = await page.evaluate((key) => {
    return {
      counts: (window as Window & { __pvuvDropped?: Record<string, number> }).__pvuvDropped ?? null,
      earlier: JSON.parse(sessionStorage.getItem(key) ?? '[]') as {
        url: string
        counts: Record<string, number>
      }[],
    }
  }, DROPS_KEY)
  const none = { requests: 0, events: 0, fields: 0 }
  for (const page of earlier) expect(page.counts, `换页前 ${page.url} 的丢弃计数`).toEqual(none)
  if (counts) expect(counts).toEqual(none)
}

/** 整页换页前旧文档的丢弃计数（capturePvuv 写入） */
const DROPS_KEY = '__e2ePvuvDroppedEarlier'

/**
 * 用例结束前让 sendBeacon 与 fetch 失效：关闭页面触发 pagehide 时 f.js 会再发一次 page_leave，
 * 防止它在拦截卸载后到达真实服务。
 */
export async function silencePvuv(page: Page) {
  if (page.isClosed()) return
  await page
    .evaluate(() => {
      const noop = () => true
      Navigator.prototype.sendBeacon = noop
      Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: noop })
      window.fetch = () => Promise.resolve(new Response(null, { status: 204 }))
    })
    .catch(() => {})
}

/**
 * 等 f.js 插入并就绪；同时确认只有一份，且 data-site 是当前站点自己的 site（两站不串）。
 * f.js 在水合后才插入：先等根元素的水合标记（开发服务器冷启动或整套连跑时水合可能超过 20 秒），再等 f.js
 */
export async function waitForPvuv(page: Page) {
  await expect(page.locator('html[data-hydrated]')).toBeAttached({ timeout: 60_000 })
  await page.waitForFunction(
    (id) => {
      const script = document.querySelector(id)
      return Boolean(script && (window as Window & { pvuv?: { q?: unknown } }).pvuv)
    },
    SCRIPT,
    { timeout: 20_000 },
  )
  await expect(page.locator(FJS)).toHaveCount(1)
  const site = PVUV_SITE_BY_HOST[new URL(page.url()).hostname.replace(/^www\./, '')]
  await expect(page.locator(SCRIPT)).toHaveAttribute('data-site', site ?? '(未登记的站点)')
}

/**
 * 访客所在页面（按 <html lang>）未登录进入应用区时应落到的登录页：本站、同语言前缀
 * （server/login-redirect.server.ts）。两站英文页面都进无前缀的英文登录页。
 */
const LOGIN_PREFIX: Record<'east' | 'west', Record<string, string>> = {
  east: { en: '', 'zh-Hant': '/zh-hant', 'zh-Hans': '/zh-hans', ko: '/ko', ja: '/ja' },
  west: { en: '', es: '/es' },
}

async function expectedLoginUrl(page: Page) {
  const here = new URL(page.url())
  const lang = await page.evaluate(() => document.documentElement.lang)
  const site = /(^|\.)ganjiday\.com$|^east\.localhost$/.test(here.hostname) ? 'east' : 'west'
  const prefix = LOGIN_PREFIX[site][lang]
  if (prefix === undefined) throw new Error(`${here.href} 的页面语言 ${lang} 不是${site}站的语言`)
  return `${here.origin}${prefix}/login`
}

/**
 * 客户端跳转：页面里有指向该路径的站内链接时点它（TanStack Router 走 pushState），
 * 否则直接 pushState（f.js 包住了 pushState，同样把上一个地址记为 referrer；`toLogin` 时走路由器，守卫才会执行）。
 * 触发前先算好终点：本站的完整目标地址；`toLogin`（未登录进入应用区）时是按来源页面语言算出的本站登录页
 * ——地址栏会先切到应用区地址，守卫随后整页转去登录页，所以不能把应用区地址当作到达。
 * 跳进分享页时，输出过 Cloudflare 脚本的文档会整页重载一次（track.ts 的 reloadSharePage）：等到没有该脚本的新文档水合完成才返回。
 */
export async function clientNavigateTo(
  page: Page,
  pathAndQuery: string,
  options: { toLogin?: boolean } = {},
) {
  const target = new URL(pathAndQuery, page.url())
  const expected = options.toLogin
    ? await expectedLoginUrl(page)
    : `${target.origin}${decodeURI(target.pathname)}`
  const at = (url: URL) => `${url.origin}${decodeURI(url.pathname)}`
  const reached = page.waitForURL((url) => at(url) === expected)
  // 进应用区这一跳要是真正的客户端跳转：应用区不发文档请求，由服务端函数返回登录跳转（整页去登录页）
  const appDocuments: string[] = []
  const onRequest = (request: Request) => {
    const url = new URL(request.url())
    if (request.resourceType() === 'document' && /^\/app(\/|$)/.test(url.pathname))
      appDocuments.push(url.pathname)
  }
  // 触发前就开始等：同源服务端函数返回的登录跳转（响应带 location，客户端据此整页去登录页）。
  // 请求失败、返回别的内容时等不到，这一跳失败
  const loginResponse = options.toLogin
    ? page.waitForResponse(
        (response) => {
          const url = new URL(response.url())
          return (
            url.origin === target.origin &&
            url.pathname.startsWith('/_serverFn/') &&
            response.headers().location !== undefined
          )
        },
        { timeout: 30_000 },
      )
    : undefined
  if (options.toLogin) page.on('request', onRequest)
  // 守门代码定义的变量在，说明这份文档输出过 Cloudflare 脚本；没有该脚本时不会重载
  const reloads =
    isSharePath(target.pathname) && (await page.evaluate(() => '__cfBeacon' in window))
  await page.evaluate(
    ({ href, viaRouter }) => {
      const existing = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].find(
        (anchor) => anchor.href === new URL(href, location.href).href,
      )
      if (existing) return existing.click()
      // 直接 pushState 只改地址栏、路由不加载：要经过守卫时走路由器（传站内路径与查询串，绝对网址会让路由器整页加载）
      if (viaRouter)
        void (
          window as unknown as { __TSR_ROUTER__: { navigate(o: { href: string }): Promise<void> } }
        ).__TSR_ROUTER__.navigate({ href })
      else window.history.pushState(window.history.state, '', href)
    },
    { href: `${target.pathname}${target.search}`, viaRouter: options.toLogin === true },
  )
  await reached
  if (reloads)
    await page.waitForFunction(
      () => !('__cfBeacon' in window) && document.documentElement.dataset.hydrated !== undefined,
      undefined,
      { timeout: 60_000 },
    )
  if (!options.toLogin) return
  page.off('request', onRequest)
  // 守卫转去登录页是整页加载：等新文档的路由完成，再核对完整地址（不带查询串与片段）
  await waitForRouterAt(page, expected)
  expect(page.url(), '路由完成后的完整地址').toBe(encodeURI(expected))
  expect(appDocuments, '进应用区不应发起文档请求（应是客户端跳转）').toEqual([])
  const response = await loginResponse
  expect(response?.ok(), '服务端函数的登录跳转响应').toBe(true)
  expect(
    new URL(response?.headers().location ?? '', target.origin).href,
    '服务端函数返回的登录地址（完整地址）',
  ).toBe(encodeURI(expected))
}

/** 等新文档的路由完成首次导航、停在预期地址（resolvedLocation 是最近一次完成的导航，对外地址） */
async function waitForRouterAt(page: Page, expected: string) {
  await page.waitForFunction(
    (path) => {
      const router = (
        window as unknown as {
          __TSR_ROUTER__?: { state: { resolvedLocation?: { publicHref: string } } }
        }
      ).__TSR_ROUTER__
      const href = router?.state.resolvedLocation?.publicHref
      return href !== undefined && decodeURI(new URL(href, location.origin).pathname) === path
    },
    decodeURI(new URL(expected).pathname),
    { timeout: 60_000 },
  )
}

/** 走真实路由的客户端跳转（TanStack Router 在浏览器中挂在 self.__TSR_ROUTER__，同 pvuv.spec.ts）。 */
export async function routerNavigate(page: Page, href: string) {
  await page.waitForFunction(() => '__TSR_ROUTER__' in window, undefined, { timeout: 60_000 })
  await page.evaluate(async (target) => {
    const router = (
      window as unknown as { __TSR_ROUTER__: { navigate(o: { href: string }): Promise<void> } }
    ).__TSR_ROUTER__
    await router.navigate({ href: target })
  }, href)
  const expected = decodeURI(new URL(href, 'http://x').pathname)
  await page.waitForURL((url) => decodeURI(url.pathname) === expected)
}

/** f.js 发送的批量事件需要页面隐藏或定时器才发出：切到隐藏状态触发 page_leave 与积压事件 */
export async function flushPvuv(page: Page) {
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.waitForTimeout(500)
}

/** 会读取 `?unlock=` 的结果页路径（URL 编码形式，与 f.js 上报的 pathname 一致） */
export function toolPath(origin: string): string {
  const { hostname } = new URL(origin)
  return hostname === 'ganjiday.com' || hostname.startsWith('east.')
    ? `/zh-hant/${encodeURIComponent('八字排盤')}`
    : '/numerology-calculator'
}

export interface PvuvScenario {
  readonly name: string
  /** true：场景结束时页面恰好加载了一份 f.js 并至少上报过一次（确认不是空跑）；false：全程不加载 f.js、没有上报 */
  readonly expectReports: boolean
  run(
    page: Page,
    origin: string,
    fake: FakeValues,
    captured: readonly CapturedReport[],
  ): Promise<void>
}

/**
 * 调查报告实测表的每一行，加上「先开公开页、客户端跳进敏感页再跳出」与「整页跳转带 referrer」的路径。
 * 落地在敏感页时 f.js 不加载，之后客户端跳到普通公开页才加载；落地在公开页（工具页 #r=、?unlock=）时
 * f.js 立即加载，地址字段在发送前改写。
 */
/** 浏览器发送「请勿跟踪」或「全局隐私控制」：公开页不加载 f.js（模板 startPvuv 的 trackingAllowed） */
function privacySignalScenario(
  name: string,
  signal: 'doNotTrack' | 'globalPrivacyControl',
): PvuvScenario {
  return {
    name,
    expectReports: false,
    async run(page, origin) {
      await page.addInitScript((key) => {
        Object.defineProperty(Navigator.prototype, key, {
          configurable: true,
          get: () => (key === 'doNotTrack' ? '1' : true),
        })
      }, signal)
      await page.goto(`${origin}/pricing`)
      await expect(page.locator(CONFIG)).toHaveCount(1)
      await page.waitForFunction(() => '__TSR_ROUTER__' in window, undefined, { timeout: 60_000 })
      await page.waitForTimeout(1_500)
      await clientNavigateTo(page, '/')
      await page.waitForTimeout(1_500)
      await expect(page.locator(FJS)).toHaveCount(0)
    },
  }
}

export const PVUV_SCENARIOS: readonly PvuvScenario[] = [
  privacySignalScenario('发送 DNT 的访客不加载 f.js', 'doNotTrack'),
  privacySignalScenario('发送 GPC 的访客不加载 f.js', 'globalPrivacyControl'),
  {
    name: '直接打开邮箱验证页与注册页：水合后仍不加载 f.js',
    expectReports: false,
    async run(page, origin, fake) {
      await page.goto(`${origin}/verify-email?token=${fake.resetToken}`)
      await expectNoPvuv(page)
      await page.goto(`${origin}/register`)
      await expectNoPvuv(page)
    },
  },
  {
    name: '完整浏览：首页 → 工具 → 结果 → 定价 → 首页，每一步只有一份 f.js',
    expectReports: true,
    async run(page, origin, fake, captured) {
      // 五步各要等一次攒批上报，超过默认的单条 30 秒
      test.setTimeout(120_000)
      const tool = toolPath(origin)
      // 记下页面实际走过的地址（含查询串）：上报里的查询串已被改写，结果步骤据此确认确实带着 ?unlock= 导航
      await page.addInitScript(() => {
        const target = window as Window & { __e2eNavigations?: string[] }
        target.__e2eNavigations = [location.href]
        for (const name of ['pushState', 'replaceState'] as const) {
          const original = history[name].bind(history)
          // 原方法成功返回后才记：只记已提交的地址
          history[name] = (data, unused, url) => {
            const result = original(data, unused, url)
            if (url != null) target.__e2eNavigations?.push(location.href)
            return result
          }
        }
      })
      // 首页与工具页同一语言：东方站 / 是英文首页，跨语言跳转不走客户端路由，从繁中首页出发
      const home = new URL(origin).hostname === 'ganjiday.com' ? '/zh-hant' : '/'
      await page.goto(`${origin}${home}`)
      await waitForPvuv(page)
      await waitForPageview(captured, home)
      const result = `${tool}?unlock=${fake.unlock}&checkout=success`
      const navigations = () =>
        page.evaluate(
          () => (window as Window & { __e2eNavigations?: string[] }).__e2eNavigations ?? [],
        )
      const pricing = home === '/' ? '/pricing' : `${home}/pricing`
      for (const step of [tool, result, pricing, home]) {
        const since = captured.length
        const navigatedBefore = (await navigations()).length
        await routerNavigate(page, step)
        if (step === result) {
          // f.js 只在路径变化时记页面浏览：结果页与工具页同路径、只多了查询串，不产生新的页面浏览。
          // 改为核对这一步提交的导航：路径是工具页、unlock 与 checkout 精确相等（不在历史里搜子串，
          // 否则 notunlock 或缺 checkout 也会通过）。路由之后若清理查询串，清理前已提交的地址仍在这一步的记录里
          const committed = (await navigations())
            .slice(navigatedBefore)
            .map((href) => new URL(href))
          expect(
            committed.some(
              (url) =>
                decodeURI(url.pathname) === decodeURI(new URL(tool, 'http://x').pathname) &&
                url.searchParams.get('unlock') === fake.unlock &&
                url.searchParams.get('checkout') === 'success',
            ),
            `结果步骤提交的导航 ${committed.map((url) => url.pathname + url.search).join(' ')}`,
          ).toBe(true)
        } else {
          // 每一步只认这一步之后新产生的页面浏览（最后一步与首屏同路径）
          await waitForPageview(captured, new URL(step, 'http://x').pathname, since)
        }
        await expect(page.locator(FJS)).toHaveCount(1)
        await expect(page.locator(SCRIPT)).toHaveCount(1)
      }
    },
  },
  {
    name: '重置密码 ?token= 落地后客户端跳到首页',
    expectReports: true,
    async run(page, origin, fake, captured) {
      await page.goto(`${origin}/reset-password?token=${fake.resetToken}`)
      await expectNoPvuv(page)
      await clientNavigateTo(page, '/')
      await waitForPvuv(page)
      await waitForPageview(captured, '/')
    },
  },
  {
    name: '接受邀请 ?id= 落地（未登录时被带到登录页）后客户端跳到首页',
    expectReports: true,
    async run(page, origin, fake, captured) {
      await page.goto(`${origin}/accept-invitation?id=${fake.inviteId}`)
      await expectNoPvuv(page)
      await clientNavigateTo(page, '/')
      await waitForPvuv(page)
      await waitForPageview(captured, '/')
    },
  },
  {
    name: '分享页路径令牌落地后客户端跳到首页',
    expectReports: true,
    async run(page, origin, fake, captured) {
      await page.goto(`${origin}/s/sample/${fake.shareToken}`)
      await expectNoPvuv(page)
      await clientNavigateTo(page, '/')
      await waitForPvuv(page)
      await waitForPageview(captured, '/')
    },
  },
  {
    // 工具页会读取并清掉能解码的 #r=，这里用不读取片段的公开页，保证脚本看到片段
    name: '带 #r= 分享片段（出生数据）的公开页落地，再客户端跳到首页',
    expectReports: true,
    async run(page, origin, fake, captured) {
      await page.goto(`${origin}/pricing#r=${fake.share}`)
      await waitForPvuv(page)
      await waitForPageview(captured, '/pricing')
      await clientNavigateTo(page, '/')
      await waitForPageview(captured, '/')
    },
  },
  {
    name: '结果页 ?unlock= 与 &checkout= 落地，再客户端跳到首页',
    expectReports: true,
    async run(page, origin, fake, captured) {
      // 结果页因站点而异：西方站数字学计算器，东方站八字排盤
      const tool = toolPath(origin)
      await page.goto(`${origin}${tool}?unlock=${fake.unlock}&checkout=success`)
      await waitForPvuv(page)
      await waitForPageview(captured, tool)
      await clientNavigateTo(page, '/')
      await waitForPageview(captured, '/')
    },
  },
  {
    name: '先开公开页，客户端跳进重置密码页（带查询串）再跳出，最后跳进应用区',
    expectReports: true,
    async run(page, origin, fake, captured) {
      // 两次整页加载、五次客户端跳转，加跳进分享页的一次重载，开发服务器上每步 4–6 秒，超过默认的单条 30 秒
      test.setTimeout(120_000)
      await page.goto(`${origin}/`)
      await waitForPvuv(page)
      await waitForPageview(captured, '/')
      await clientNavigateTo(page, `/reset-password?token=${fake.spaToken}`)
      await clientNavigateTo(page, '/pricing')
      await waitForPageview(captured, '/pricing')
      await clientNavigateTo(page, `/s/sample/${fake.shareToken}`)
      // 开头的首页事件不算：只认跳回首页之后新收到的
      const since = captured.length
      await clientNavigateTo(page, '/')
      await waitForPageview(captured, '/', since)
      // 最后进应用区（带令牌）：未登录会整页转到本站、来源页面语言的登录页，旧文档的事件在换页时送出
      await clientNavigateTo(
        page,
        `/app/personal/billing-return?provider=paypal&token=${fake.appToken}`,
        { toLogin: true },
      )
      // 登录页不加载 f.js：回到首页（新文档），用例末尾的核对落在公开页上
      await page.goto(`${origin}/`)
      await waitForPvuv(page)
    },
  },
  {
    name: '从重置密码页整页跳到首页：来源只有域名',
    expectReports: true,
    async run(page, origin, fake, captured) {
      await page.goto(`${origin}/reset-password?token=${fake.fullToken}`)
      await page.evaluate(() => {
        window.location.assign('/')
      })
      await page.waitForURL((url) => url.pathname === '/')
      expect(await page.evaluate(() => document.referrer)).toBe(`${origin}/`)
      await waitForPvuv(page)
      await waitForPageview(captured, '/')
    },
  },
  {
    name: '自定义事件的地址类属性（landing_path、href）经同样规则改写',
    expectReports: true,
    async run(page, origin, fake, captured) {
      await page.goto(`${origin}/pricing`)
      await waitForPvuv(page)
      await waitForPageview(captured, '/pricing')
      await page.evaluate((token) => {
        const pvuv = (window as Window & { pvuv?: (...args: unknown[]) => void }).pvuv
        pvuv?.('event', 'e2e_probe', {
          landing_path: `/reset-password?token=${token}`,
          href: `https://example.com/x?token=${token}`,
          tool: 'probe',
        })
      }, fake.resetToken)
      await expect
        .poll(() => captured.some((report) => report.body.includes('e2e_probe')), {
          timeout: 20_000,
        })
        .toBe(true)
    },
  },
  {
    name: '外链点击的地址只留 origin',
    expectReports: true,
    async run(page, origin, fake, captured) {
      await page.goto(`${origin}/pricing`)
      await waitForPvuv(page)
      await waitForPageview(captured, '/pricing')
      const outbound = `https://example.com/out?token=${fake.resetToken}`
      await expectOpenedTab(page, outbound, () =>
        page.evaluate((href) => {
          const link = document.createElement('a')
          link.href = href
          link.target = '_blank'
          link.textContent = 'out'
          document.body.appendChild(link)
          link.click()
        }, outbound),
      )
      await expect
        .poll(() => captured.some((report) => report.body.includes('outbound_click')), {
          timeout: 20_000,
        })
        .toBe(true)
    },
  },
  {
    name: 'not_found 的来源（上一页为带令牌的敏感页）经改写',
    expectReports: true,
    async run(page, origin, fake, captured) {
      await page.goto(`${origin}/pricing`)
      await waitForPvuv(page)
      await waitForPageview(captured, '/pricing')
      await clientNavigateTo(page, `/reset-password?token=${fake.spaToken}`)
      // f.js 在页面带 <meta name="pvuv:404"> 时于页面浏览后发 not_found，来源是上一个地址
      await page.evaluate(() => {
        const meta = document.createElement('meta')
        meta.name = 'pvuv:404'
        document.head.appendChild(meta)
      })
      await clientNavigateTo(page, '/no-such-page-e2e')
      await expect
        .poll(() => captured.some((report) => report.body.includes('not_found')), {
          timeout: 20_000,
        })
        .toBe(true)
    },
  },
  {
    name: '首触来源是另一个站（只是主机名）时事件照常发出、来源保留',
    expectReports: true,
    async run(page, origin, _fake, captured) {
      const other = new URL(origin).hostname === 'ganjiday.com' ? 'arcanumber.com' : 'ganjiday.com'
      await page.goto(`${origin}/pricing?utm_source=${other}`, { referer: `https://${other}/` })
      await waitForPvuv(page)
      await waitForPageview(captured, '/pricing')
      await page.evaluate((source) => {
        const pvuv = (window as Window & { pvuv?: (...args: unknown[]) => void }).pvuv
        pvuv?.('event', 'e2e_source', { source, tool: 'probe' })
      }, other)
      await expect
        .poll(() => captured.some((report) => report.body.includes('e2e_source')), {
          timeout: 20_000,
        })
        .toBe(true)
      const events = captured.flatMap((report) => {
        const parsed = JSON.parse(report.body) as unknown
        return (Array.isArray(parsed) ? parsed : [parsed]) as {
          e?: string
          ft?: { s?: string }
          p?: { source?: string }
        }[]
      })
      expect(events.find((item) => item.e === 'e2e_source')?.p?.source).toBe(other)
      expect(events.find((item) => item.e === 'pageview')?.ft?.s).toBe(other)
    },
  },
]
