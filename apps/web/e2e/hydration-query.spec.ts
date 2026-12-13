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

/** 水合完成后的观察时长：恢复性水合错误与水合后的重新加载都在这段时间内出现 */
const OBSERVE_MS = 10_000

interface Visit {
  readonly page: Page
  readonly errors: string[]
  /** 文档加载后发出的页面数据请求（server function） */
  readonly dataRequests: string[]
  /** 服务端返回的 HTML 里的 robots */
  readonly serverRobots: string | undefined
}

/**
 * 在独立的浏览器上下文里打开一页，等到水合完成后再观察 OBSERVE_MS。
 * 每页各开一个上下文、同一条用例里的页面并行观察，冒烟总时长不随页数线性增加。
 */
const contexts: BrowserContext[] = []
test.afterEach(async () => {
  await Promise.all(contexts.splice(0).map((context) => context.close()))
})

async function visit(browser: Browser, baseURL: string, path: string): Promise<Visit> {
  const context = await browser.newContext({ baseURL })
  contexts.push(context)
  const page = await context.newPage()
  await servePrerenderedHtml(page)
  const errors = collectHydrationErrors(page)
  const dataRequests: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/_serverFn/')) dataRequests.push(request.url())
  })
  const response = await page.goto(path, { waitUntil: 'load' })
  expect(response?.status(), path).toBe(200)
  const serverRobots = (await response?.text())?.match(/<meta name="robots" content="([^"]+)"/)?.[1]
  // 水合完成：<main> 挂上 React 节点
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
  await page.waitForTimeout(OBSERVE_MS)
  return { page, errors, dataRequests, serverRobots }
}

const visitAll = (browser: Browser, baseURL: string, paths: readonly string[]) =>
  Promise.all(paths.map((path) => visit(browser, baseURL, path)))

const head = (page: Page) =>
  page.evaluate(() => ({
    h1: document.querySelector('main h1')?.textContent?.trim(),
    robots: document.querySelector('meta[name="robots"]')?.getAttribute('content') ?? undefined,
    canonical: document.querySelector('link[rel="canonical"]')?.getAttribute('href'),
  }))

// 首次访问时 dev 服务器要编译页面模块
test.describe.configure({ timeout: 120_000 })

const BAZI = `/zh-hans/${encodeURI('八字排盘')}`
const MANSERYEOK = `/ko/${encodeURI('만세력')}`
const TOJEONG = `/ko/${encodeURI('토정비결')}`
const ALMANAC = `/zh-hans/${encodeURI('黄历')}`
const MOON_JANUARY = '/moon-calendar/january'
const ANGEL = '/angel-numbers/000'
const QUERY_ROBOTS = 'noindex, follow'

test('预渲染页带统计、广告与未知参数打开时水合无报错', async ({ browser, baseURL }) => {
  const paths = [
    ...['?x=1', '?utm_source=a&utm_medium=b', '?fbclid=abc', '?gclid=abc'].map((q) => BAZI + q),
    // 两段地址的内容页（routes/$section/$item.tsx）与西方站工具页
    `${ANGEL}?utm_source=a`,
    '/life-path-number?x=1',
  ]
  const visits = await visitAll(browser, baseURL ?? '', paths)
  visits.forEach(({ errors }, i) => {
    expect(errors, paths[i]).toEqual([])
  })
})

test('分享链接带统计参数打开：水合无报错，并按分享输入出结果', async ({ browser, baseURL }) => {
  const share = encodeShareInput({ year: '1990', month: '5', day: '15', time: '10:30' })
  const { page, errors } = await visit(
    browser,
    baseURL ?? '',
    `${MANSERYEOK}?utm_source=newsletter#r=${share}`,
  )
  // 1990-05-15 10:30 的日柱 = 庚辰
  await expect(page.locator('#pillars [data-pillar="day"]')).toContainText(/庚|경/)
  expect(errors).toEqual([])
})

test('首帧之后只为当前页用到的参数取一次数据', async ({ browser, baseURL }) => {
  const tojeongShare = [
    `${TOJEONG}?gwae=111&year=2027&utm_source=a`,
    // 等价地址：百分号编码与重复键，路由规范化地址的那次加载即按分享参数取数
    `${TOJEONG}?gwae=%31%31%31&year=2027`,
    `${TOJEONG}?gwae=111&gwae=111&year=2027`,
  ]
  // 天使数字页不读 `?year=`（别的页面登记的参数）：与未登记的参数一样对待。规范地址时路由本身会重新取一次
  // 页面数据（未登记参数同样如此），所以等价地址与同形的未登记参数比较
  const angel = [
    [`${ANGEL}?year=2027`, ANGEL],
    [`${ANGEL}?year=%32%30%32%37`, `${ANGEL}?x=%32%30%32%37`],
    [`${ANGEL}?year=2027&year=2028`, `${ANGEL}?x=2027&x=2028`],
  ] as const
  const [tojeongPlain, ...visits] = await visitAll(browser, baseURL ?? '', [
    TOJEONG,
    ...tojeongShare,
    ...angel.flat(),
  ])
  const shareVisits = visits.slice(0, tojeongShare.length)
  const angelVisits = visits.slice(tojeongShare.length)
  for (const [i, { page, errors, dataRequests }] of shareVisits.entries()) {
    const path = tojeongShare[i]
    expect(errors, path).toEqual([])
    expect(dataRequests.length, path).toBe((tojeongPlain?.dataRequests.length ?? 0) + 1)
    await expect(page.locator('#result > *'), path).not.toHaveCount(0)
    expect((await head(page)).robots, path).toBe(QUERY_ROBOTS)
  }
  for (const [i, [path]] of angel.entries()) {
    const registered = angelVisits[i * 2] as Visit
    const unregistered = angelVisits[i * 2 + 1] as Visit
    expect(registered.errors, path).toEqual([])
    expect(registered.dataRequests.length, path).toBe(unregistered.dataRequests.length)
  }
})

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

test('月相与黄历的登记参数保留原值：结果、规范地址与 robots 同改动前', async ({
  browser,
  baseURL,
  request,
}) => {
  const moon = [
    // 路由把 `?year=` 按 JSON 解析：数组取其文字（2028），对象无效回到默认年份；带参数一律不进索引
    { path: `${MOON_JANUARY}?year=2028`, h1: /2028/ },
    { path: `${MOON_JANUARY}?year=%5B2028%5D`, h1: /2028/ },
    { path: `${MOON_JANUARY}?year=%7B%7D`, h1: 'plain' },
  ] as const
  const [moonPlain, ...visits] = await visitAll(browser, baseURL ?? '', [
    MOON_JANUARY,
    ...moon.map(({ path }) => path),
  ])
  if (!moonPlain) throw new Error('missing plain visit')
  const moonPlainHead = await head(moonPlain.page)
  expect(moonPlainHead.robots).toBeUndefined()
  for (const [i, { path, h1 }] of moon.entries()) {
    const { page, errors, serverRobots } = visits[i] as Visit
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
