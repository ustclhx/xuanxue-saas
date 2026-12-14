import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test'
import { isPrerenderedPath } from '../src/features/marketing/prerender.ts'
import { encodeShareInput } from '../src/features/tools/share.ts'
import { isMoonQueryRequest } from '../src/features/west-content/moon/paths.ts'
import { locales } from '../src/paraglide/runtime.js'
import { collectHydrationErrors } from './hydration-errors.ts'

/**
 * 事项 277：带查询参数打开公开页时水合不报错，分享参数照常生效，登记参数的结果与索引规则不变，
 * 首帧之后只为当前页面用到的参数取一次数据。
 * 线上预渲染页对任何查询串都返回同一份 HTML（features/site/static-pages.ts 去掉查询串读文件），
 * 本地 dev 则按完整地址 SSR，所以这里照线上的取舍改写文档请求：预渲染页按不带查询串的地址取 HTML，
 * 浏览器地址栏仍带参数。走 SSR 的页面（黄历、月相 `?year=`）照原地址请求。
 */
async function servePrerenderedHtml(page: Page) {
  await page.route(
    (url) => url.search !== '' && url.hostname.endsWith('localhost'),
    (route) => {
      const url = new URL(route.request().url())
      const prerendered =
        route.request().resourceType() === 'document' &&
        isPrerenderedPath(url.pathname, locales) &&
        !isMoonQueryRequest(url.pathname, url.searchParams)
      if (!prerendered) return route.fallback()
      url.search = ''
      return route.fallback({ url: url.href })
    },
  )
}

/** 水合完成：<main> 挂上 React 节点 */
const isHydrated = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector('main')
    return !!main && Object.keys(main).some((key) => key.startsWith('__reactFiber'))
  })

/** 水合完成后的观察时长：恢复性水合错误与水合后的重新加载都在这段时间内出现 */
const OBSERVE_MS = 10_000

interface Visit {
  readonly page: Page
  readonly errors: string[]
  /**
   * 文档加载后发出的页面数据请求：带输入的 server function（GET 带 payload 或 POST）。
   * 不带输入的站点外壳读取（当前空间、公告）在 dev 下次数随时机变化（Nightly #448），与查询参数无关，不计
   */
  readonly dataRequests: string[]
  /** 服务端返回的 HTML 里的 robots */
  readonly serverRobots: string | undefined
}

/** 同时加载、水合的页面数：CI 机器较慢，全部一起加载时个别页 30 秒内水合不完 */
const LOADING_AT_ONCE = 4
let loading = 0
const waiting: (() => void)[] = []
async function loadingSlot<T>(run: () => Promise<T>): Promise<T> {
  if (loading >= LOADING_AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve))
  loading++
  try {
    return await run()
  } finally {
    loading--
    waiting.shift()?.()
  }
}

/**
 * 在独立的浏览器上下文里打开一页，等到水合完成后再观察 OBSERVE_MS。
 * 加载与水合限量进行，水合后的观察互相重叠，冒烟总时长不随页数线性增加。
 */
const contexts: BrowserContext[] = []

async function visit(browser: Browser, baseURL: string, path: string): Promise<Visit> {
  const context = await browser.newContext({ baseURL })
  contexts.push(context)
  const page = await context.newPage()
  await servePrerenderedHtml(page)
  const errors = collectHydrationErrors(page)
  const dataRequests: string[] = []
  const consoleLog: string[] = []
  page.on('console', (message) =>
    consoleLog.push(`${message.type()}: ${message.text().slice(0, 200)}`),
  )
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) consoleLog.push(`navigated: ${frame.url()}`)
  })
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (
      url.pathname.startsWith('/_serverFn/') &&
      (url.searchParams.has('payload') || request.method() === 'POST')
    )
      dataRequests.push(request.url())
  })
  const serverRobots = await loadingSlot(async () => {
    const response = await page.goto(path, { waitUntil: 'load' })
    expect(response?.status(), path).toBe(200)
    const robots = (await response?.text())?.match(/<meta name="robots" content="([^"]+)"/)?.[1]
    await expect
      .poll(() => isHydrated(page), {
        timeout: 30_000,
        message: `${path} 水合完成\n${consoleLog.join('\n')}`,
      })
      .toBe(true)
    return robots
  })
  await page.waitForTimeout(OBSERVE_MS)
  return { page, errors, dataRequests, serverRobots }
}

const head = (page: Page) =>
  page.evaluate(() => ({
    h1: document.querySelector('main h1')?.textContent?.trim(),
    robots: document.querySelector('meta[name="robots"]')?.getAttribute('content') ?? undefined,
    canonical: document.querySelector('link[rel="canonical"]')?.getAttribute('href'),
  }))

/** 服务端 HTML 里黄历日期框（年、月、日三段）的值 */
function dateFieldValue(html: string) {
  const field = html.match(/data-field="date"[\s\S]*?<\/fieldset>/)?.[0] ?? ''
  const part = (key: string) =>
    field.match(new RegExp(`<input[^>]*data-part="${key}"[^>]*>`))?.[0].match(/value="(\d+)"/)?.[1]
  return ['year', 'month', 'day'].map((key) => part(key)?.padStart(2, '0')).join('-')
}

/** 服务端 HTML 里的 robots、规范地址与黄历日期框的值 */
const htmlHead = (html: string) => ({
  robots: html.match(/<meta name="robots" content="([^"]+)"/)?.[1],
  canonical: html.match(/<link rel="canonical" href="([^"]+)"/)?.[1],
  date: dateFieldValue(html),
})

const BAZI = `/zh-hans/${encodeURI('八字排盘')}`
const MANSERYEOK = `/ko/${encodeURI('만세력')}`
const TOJEONG = `/ko/${encodeURI('토정비결')}`
const ALMANAC = `/zh-hans/${encodeURI('黄历')}`
const MOON_JANUARY = '/moon-calendar/january'
const ANGEL = '/angel-numbers/000'
const QUERY_ROBOTS = 'noindex, follow'

const UNKNOWN_QUERY_PATHS = [
  `${BAZI}?utm_source=a&utm_medium=b&fbclid=abc&gclid=abc`,
  // 西方站工具页；两段地址的内容页（routes/$section/$item.tsx）带未知参数见 ANGEL_PAIRS
  '/life-path-number?x=1',
]
const MANSERYEOK_SHARE = `${MANSERYEOK}?utm_source=newsletter#r=${encodeShareInput({ year: '1990', month: '5', day: '15', time: '10:30' })}`
const TOJEONG_SHARE = [
  `${TOJEONG}?gwae=111&year=2027&utm_source=a`,
  // 等价地址：百分号编码与重复键，路由规范化地址的那次加载即按分享参数取数
  `${TOJEONG}?gwae=%31%31%31&year=2027`,
  `${TOJEONG}?gwae=111&gwae=111&year=2027`,
]
// 天使数字页不读 `?year=`（别的页面登记的参数）：与未登记的参数一样对待。规范地址时路由本身会重新取一次
// 页面数据（未登记参数同样如此），所以等价地址与同形的未登记参数比较
const ANGEL_PAIRS = [
  [`${ANGEL}?year=2027`, ANGEL],
  [`${ANGEL}?year=%32%30%32%37`, `${ANGEL}?x=%32%30%32%37`],
] as const
const MOON = [
  // 路由把 `?year=` 按 JSON 解析：数组取其文字（2028），对象无效回到默认年份；带参数一律不进索引
  { path: `${MOON_JANUARY}?year=2028`, h1: /2028/ },
  { path: `${MOON_JANUARY}?year=%5B2028%5D`, h1: /2028/ },
  { path: `${MOON_JANUARY}?year=%7B%7D`, h1: 'plain' },
] as const

/**
 * 全部页面在 beforeAll 里一起打开、一起观察：OBSERVE_MS 只付一次，合并前冒烟的总时长基本不变
 * （冒烟总时限 8 分钟，见 playwright.smoke.config.ts）。
 */
const visits = new Map<string, Visit>()
const visited = (path: string) => {
  const result = visits.get(path)
  if (!result) throw new Error(`not visited: ${path}`)
  return result
}

test.describe('带查询参数打开公开页', () => {
  // 首次访问时 dev 服务器要编译页面模块
  test.describe.configure({ timeout: 120_000 })

  test.beforeAll(async ({ browser }, testInfo) => {
    // describe.configure 的上限只管用例；beforeAll 默认用项目的 30 秒（Nightly #448：dev 下 15 页每批 4 页加载，
    // 第三批还在水合就到点并关掉全部页面）。钩子里给出上限：预热 6 页 + 15 页分四批加载 + 10 秒观察
    test.setTimeout(180_000)
    const baseURL = testInfo.project.use.baseURL ?? ''
    const paths = [
      ...new Set([
        ...UNKNOWN_QUERY_PATHS,
        MANSERYEOK_SHARE,
        TOJEONG,
        ...TOJEONG_SHARE,
        ...ANGEL_PAIRS.flat(),
        MOON_JANUARY,
        ...MOON.map(({ path }) => path),
      ]),
    ]
    // 先逐个打开一次各页（不带参数）到水合完成，dev 服务器编译好服务端与客户端模块、预构建好依赖，
    // 再并行打开时不因冷启动超时或报错。只请求 HTML 不会编译客户端模块：首批并行页面要同时编译约 600 个
    // 模块，负载高时开发服务器主线程被占满十余秒，首批水合超过 30 秒（Nightly #448 复查）
    const warmup = await browser.newContext({ baseURL })
    contexts.push(warmup)
    const warmPage = await warmup.newPage()
    for (const pathname of new Set(paths.map((path) => new URL(path, 'http://x').pathname))) {
      await warmPage.goto(pathname, { waitUntil: 'load' })
      await expect
        .poll(() => isHydrated(warmPage), { timeout: 60_000, message: `预热 ${pathname}` })
        .toBe(true)
    }
    await warmPage.close()
    const results = await Promise.all(paths.map((path) => visit(browser, baseURL, path)))
    paths.forEach((path, i) => {
      visits.set(path, results[i] as Visit)
    })
  })

  test.afterAll(async () => {
    await Promise.all(contexts.splice(0).map((context) => context.close()))
    visits.clear()
  })

  test('预渲染页带统计、广告与未知参数打开时水合无报错', () => {
    for (const path of [...UNKNOWN_QUERY_PATHS, ...ANGEL_PAIRS.flat()])
      expect(visited(path).errors, path).toEqual([])
  })

  test('分享链接带统计参数打开：水合无报错，并按分享输入出结果', async () => {
    const { page, errors } = visited(MANSERYEOK_SHARE)
    // 1990-05-15 10:30 的日柱 = 庚辰
    await expect(page.locator('#pillars [data-pillar="day"]')).toContainText(/庚|경/)
    expect(errors).toEqual([])
  })

  test('首帧之后只为当前页用到的参数取一次数据', async () => {
    const plain = visited(TOJEONG).dataRequests.length
    for (const path of TOJEONG_SHARE) {
      const { page, errors, dataRequests } = visited(path)
      expect(errors, path).toEqual([])
      expect(dataRequests.length, path).toBe(plain + 1)
      await expect(page.locator('#result > *'), path).not.toHaveCount(0)
      expect((await head(page)).robots, path).toBe(QUERY_ROBOTS)
    }
    for (const [path, unregistered] of ANGEL_PAIRS) {
      expect(visited(path).errors, path).toEqual([])
      expect(visited(path).dataRequests.length, path).toBe(
        visited(unregistered).dataRequests.length,
      )
    }
  })

  test('月相与黄历的登记参数保留原值：结果、规范地址与 robots 同改动前', async ({ request }) => {
    const moonPlainHead = await head(visited(MOON_JANUARY).page)
    expect(moonPlainHead.robots).toBeUndefined()
    for (const { path, h1 } of MOON) {
      const { page, errors, serverRobots } = visited(path)
      const state = await head(page)
      expect(errors, path).toEqual([])
      expect(serverRobots, path).toBe(QUERY_ROBOTS)
      expect(state.robots, path).toBe(QUERY_ROBOTS)
      expect(state.canonical, path).toBe(moonPlainHead.canonical)
      if (h1 === 'plain') expect(state.h1, path).toBe(moonPlainHead.h1)
      else expect(state.h1, path).toMatch(h1)
    }

    // 黄历工具页按请求实时渲染，日期结果、robots 与规范地址都在服务端 HTML 里核对
    const almanacHtml = async (path: string) => {
      const response = await request.get(path)
      expect(response.status(), path).toBe(200)
      return htmlHead(await response.text())
    }
    const almanacPlain = await almanacHtml(ALMANAC)
    expect(almanacPlain.robots).toBeUndefined()
    expect(almanacPlain.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    for (const path of [`${ALMANAC}?date=2027-02-04`, `${ALMANAC}?date=%5B%222027-02-04%22%5D`]) {
      expect(await almanacHtml(path), path).toEqual({
        robots: QUERY_ROBOTS,
        canonical: almanacPlain.canonical,
        date: '2027-02-04',
      })
    }
  })
})
