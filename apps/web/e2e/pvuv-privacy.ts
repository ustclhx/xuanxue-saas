import { randomBytes } from 'node:crypto'
import { expect, type Page } from '@playwright/test'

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

/**
 * 按文档记下 f.js 请求次数（只算本标签页的主框架，不含弹出的新标签页）：要求是「任何页面最多加载一份」，
 * 客户端跳转留在同一文档里，整页跳转（站内有些链接本来就是整页加载）开始新文档、重新加载一份是正常的。
 * 每个用例是新的浏览器上下文，没有缓存，请求次数即加载次数。
 */
export function countFjs(page: Page): () => readonly number[] {
  const perDocument: number[] = []
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) perDocument.push(0)
    else if (/(^|\/\/)(www\.)?pvuv\.ai\/f\.js\b/.test(request.url()) && perDocument.length > 0)
      perDocument[perDocument.length - 1] = (perDocument.at(-1) ?? 0) + 1
  })
  return () => perDocument
}

/** f.js 请求总数（DNT / GPC 等不应加载的场景断言为 0） */
export const fjsTotal = (requests: () => readonly number[]) =>
  requests().reduce((sum, count) => sum + count, 0)

/** 场景结束时：页面上恰好一个 f.js 元素；每个文档最多请求一次，当前文档恰好一次 */
export async function expectSingleFjs(page: Page, requests: () => readonly number[]) {
  await expect(page.locator(FJS)).toHaveCount(1)
  const perDocument = requests()
  expect(Math.max(...perDocument), `每个文档的 f.js 请求次数 ${perDocument.join(',')}`).toBe(1)
  expect(perDocument.at(-1), '当前文档的 f.js 请求次数').toBe(1)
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
  await page.context().route('https://example.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><title>x</title>',
    }),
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

/** f.js 的页面浏览经短暂延迟才发出：等到某路径的 pageview 已被拦截，再做下一步跳转 */
export async function waitForPageview(captured: readonly CapturedReport[], pathname: string) {
  await expect
    .poll(
      () =>
        captured.some((report) => {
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
  const counts = await page.evaluate(
    () => (window as Window & { __pvuvDropped?: Record<string, number> }).__pvuvDropped ?? null,
  )
  if (counts) expect(counts).toEqual({ requests: 0, events: 0, fields: 0 })
}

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

/** 等 f.js 插入并就绪；同时确认只有一份，且 data-site 是当前站点自己的 site（两站不串） */
export async function waitForPvuv(page: Page) {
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
 * 客户端跳转：页面里有指向该路径的站内链接时点它（TanStack Router 走 pushState），
 * 否则直接 pushState（f.js 包住了 pushState，同样把上一个地址记为 referrer）。
 */
export async function clientNavigateTo(page: Page, pathAndQuery: string) {
  await page.evaluate((target) => {
    const url = new URL(target, location.href)
    const existing = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].find(
      (anchor) => anchor.href === url.href,
    )
    if (existing) existing.click()
    else window.history.pushState(window.history.state, '', url.href)
  }, pathAndQuery)
  const expected = new URL(pathAndQuery, 'http://x').pathname
  await page.waitForURL((url) => url.pathname === decodeURI(expected) || url.pathname === expected)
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
      const tool = toolPath(origin)
      await page.goto(`${origin}/`)
      await waitForPvuv(page)
      await waitForPageview(captured, '/')
      for (const step of [
        tool,
        `${tool}?unlock=${fake.unlock}&checkout=success`,
        '/pricing',
        '/',
      ]) {
        await clientNavigateTo(page, step)
        await waitForPageview(captured, new URL(step, 'http://x').pathname)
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
    name: '先开公开页，客户端跳进重置密码页与应用区（带查询串）再跳出',
    expectReports: true,
    async run(page, origin, fake, captured) {
      await page.goto(`${origin}/`)
      await waitForPvuv(page)
      await waitForPageview(captured, '/')
      await clientNavigateTo(page, `/reset-password?token=${fake.spaToken}`)
      await clientNavigateTo(page, '/pricing')
      await waitForPageview(captured, '/pricing')
      await clientNavigateTo(
        page,
        `/app/personal/billing-return?provider=paypal&token=${fake.appToken}`,
      )
      await clientNavigateTo(page, `/s/sample/${fake.shareToken}`)
      await clientNavigateTo(page, '/')
      await waitForPageview(captured, '/')
    },
  },
  {
    name: '从重置密码页整页跳到首页（同源完整 referrer）',
    expectReports: true,
    async run(page, origin, fake, captured) {
      await page.goto(`${origin}/reset-password?token=${fake.fullToken}`)
      await page.evaluate(() => {
        window.location.assign('/')
      })
      await page.waitForURL((url) => url.pathname === '/')
      expect(await page.evaluate(() => document.referrer)).toContain(fake.fullToken)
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
      const popup = page.context().waitForEvent('page')
      await page.evaluate((token) => {
        const link = document.createElement('a')
        link.href = `https://example.com/out?token=${token}`
        link.target = '_blank'
        link.textContent = 'out'
        document.body.appendChild(link)
        link.click()
      }, fake.resetToken)
      await (await popup).close()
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
