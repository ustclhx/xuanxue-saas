import { expect, type Page, test } from '@playwright/test'
import { isPrerenderedPath } from '../src/features/marketing/prerender.ts'
import { encodeShareInput } from '../src/features/tools/share.ts'
import { isMoonQueryRequest } from '../src/features/west-content/moon/paths.ts'
import { locales } from '../src/paraglide/runtime.js'
import { collectHydrationErrors } from './hydration-errors.ts'

/**
 * 事项 277：带查询参数打开公开页时水合不报错，分享参数照常生效。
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

async function visit(page: Page, path: string) {
  const response = await page.goto(path, { waitUntil: 'load' })
  expect(response?.status(), path).toBe(200)
  // 水合完成：<main> 挂上 React 节点；再留时间给恢复性错误与水合后的重新加载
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
  await page.waitForTimeout(1_500)
}

// 首次访问时 dev 服务器要编译页面模块，一条用例访问多页
test.describe.configure({ timeout: 120_000 })

const BAZI = `/zh-hans/${encodeURI('八字排盘')}`
const MANSERYEOK = `/ko/${encodeURI('만세력')}`
const TOJEONG = `/ko/${encodeURI('토정비결')}`
const UNKNOWN_QUERIES = ['?x=1', '?utm_source=a&utm_medium=b', '?fbclid=abc', '?gclid=abc']

test('预渲染页带统计、广告与未知参数打开时水合无报错', async ({ page }) => {
  await servePrerenderedHtml(page)
  const errors = collectHydrationErrors(page)
  for (const query of UNKNOWN_QUERIES) {
    await visit(page, `${BAZI}${query}`)
    expect(errors, `${decodeURI(BAZI)}${query}`).toEqual([])
  }
  // 两段地址的内容页（routes/$section/$item.tsx）与西方站工具页
  for (const path of ['/angel-numbers/000?utm_source=a', '/life-path-number?x=1']) {
    await visit(page, path)
    expect(errors, path).toEqual([])
  }
})

test('分享链接带统计参数打开：水合无报错，并按分享输入出结果', async ({ page }) => {
  await servePrerenderedHtml(page)
  const errors = collectHydrationErrors(page)
  const share = encodeShareInput({ year: '1990', month: '5', day: '15', time: '10:30' })
  await visit(page, `${MANSERYEOK}?utm_source=newsletter#r=${share}`)
  // 1990-05-15 10:30 的日柱 = 庚辰
  await expect(page.locator('#pillars [data-pillar="day"]')).toContainText(/庚|경/)
  expect(errors).toEqual([])
})

test('토정비결 预渲染页带分享参数打开：水合无报错，结果按参数显示', async ({ page }) => {
  await servePrerenderedHtml(page)
  const errors = collectHydrationErrors(page)
  await visit(page, `${TOJEONG}?gwae=111&year=2027&utm_source=a`)
  await expect(page.locator('#result > *')).not.toHaveCount(0)
  expect(errors).toEqual([])
})
