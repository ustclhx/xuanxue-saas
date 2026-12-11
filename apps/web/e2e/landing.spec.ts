/// <reference lib="dom" />
import { type Browser, type BrowserContextOptions, expect, type Page, test } from '@playwright/test'
import { hydrated } from './fixtures.ts'

// 品牌落地页（openspec separate-landing-homepage tasks 4.1–4.3，specs/home-hub）：
// 首页不含工具表单，首屏唯一主按钮指向本语言主工具页；今日条服务端只输出骨架，
// 浏览器内填入当日干支 / Universal Day，填入前后尺寸不变。
const HOMES = [
  { name: '繁中', east: true, path: '/zh-hant', tool: `/zh-hant/${encodeURI('八字排盤')}` },
  { name: '简中', east: true, path: '/zh-hans', tool: `/zh-hans/${encodeURI('八字排盘')}` },
  { name: '韩语', east: true, path: '/ko', tool: `/ko/${encodeURI('만세력')}` },
  { name: '西方站', east: false, path: '/', tool: '/life-path-number' },
] as const

function homeUrl(home: (typeof HOMES)[number]) {
  const url = new URL(home.path, test.info().project.use.baseURL)
  // `east.localhost` 由浏览器解析到本机，站点识别见 features/site/site.ts
  if (home.east) url.hostname = 'east.localhost'
  return url.href
}

/**
 * 当日信息（TodayLines）所在的块：平时是今日条（`[data-landing-block="today"]` 里的色带）；
 * 季节窗口内首页出现年度色带、东方站季节位换回每日入口时，今日条不渲染（每个工具在首页只链接一次），
 * 当日两行改在精选区季节位卡片里（`[data-season="daily"]`，annual-report-2027 设计规格 §1.3，#398）。
 * 两处都要保证：填入当日信息前后，所在块、两行文字与所在区块的尺寸及到下一区块的距离不变。
 */
const TODAY_HOST = '[data-landing-block="today"] .bg-surface-2, [data-season="daily"]'

/** 当日信息所在块（今日条色带或季节位卡片）、其中两行文字的高度，所在区块的尺寸，以及该区块到下一个区块的距离 */
const stripMetrics = (page: Page) =>
  page.evaluate((selector) => {
    const hosts = document.querySelectorAll(selector)
    const host = hosts[0]
    const today = host?.querySelector('[data-today]')
    const block = host?.closest('[data-landing-block]')
    const next = block?.nextElementSibling
    if (hosts.length !== 1 || !host || !today || !block || !next) return null
    const box = (element: Element) => {
      const rect = element.getBoundingClientRect()
      return { width: rect.width, height: rect.height }
    }
    const lines = [...today.children].map((line) => line.getBoundingClientRect().height)
    return {
      host: box(host),
      lines,
      block: box(block),
      gapToNext: next.getBoundingClientRect().top - block.getBoundingClientRect().bottom,
    }
  }, TODAY_HOST)

/**
 * 两次测量都不下载字体：站点字体由脚本插入，不执行脚本的页面没有；字体不同时所在区块里其他卡片的
 * 标题折行不同，区块高度会差出整行（CI 的韩文系统字体下 390px 差 56px），与当日信息是否填入无关。
 */
async function fontlessContext(browser: Browser, options: BrowserContextOptions) {
  const context = await browser.newContext(options)
  await context.route('**/*', (route) =>
    route.request().resourceType() === 'font' ? route.abort() : route.fallback(),
  )
  return context
}

async function measure(browser: Browser, url: string, viewport: { width: number; height: number }) {
  // 未执行脚本时的页面即服务端输出的骨架
  const staticContext = await fontlessContext(browser, { viewport, javaScriptEnabled: false })
  const staticPage = await staticContext.newPage()
  await staticPage.goto(url)
  const skeleton = await stripMetrics(staticPage)
  const skeletonText = await staticPage.locator('main [data-today]').innerText()
  await staticContext.close()

  const context = await fontlessContext(browser, { viewport })
  const page = await context.newPage()
  await page.goto(url)
  // 当日信息在水合后的 effect 里填入；CI 的 dev 服务器水合需 4–6 秒（fixtures.ts hydrated，#391）
  await hydrated(page)
  // data-today 在今日两行的容器上（TodayLines，今日条与季节位共用，#294）
  await expect(page.locator('main [data-today]')).toHaveAttribute('data-today', 'ready')
  await page.evaluate(() => document.fonts.ready)
  const filled = await stripMetrics(page)
  const filledText = await page.locator('main [data-today]').innerText()
  await context.close()
  return { skeleton, filled, skeletonText, filledText }
}

for (const home of HOMES) {
  test.describe(`落地页（${home.name}）`, () => {
    test('没有工具表单，唯一主按钮指向主工具页', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(homeUrl(home))
      await expect(page.locator('main h1')).toHaveCount(1)
      await expect(page.locator('main :is(form, input, select, textarea)')).toHaveCount(0)
      const cta = page.locator('main [data-landing-cta]')
      await expect(cta).toHaveCount(1)
      await expect(cta).toHaveAttribute('href', home.tool)
      // 手机首屏内可见
      await expect(cta).toBeInViewport()
      await cta.click()
      await expect(page).toHaveURL((url) => url.pathname === home.tool)
      await expect(page.locator('main form').first()).toBeVisible()
    })

    test('今日信息：服务端只有骨架，填入当日信息后尺寸与到下一区块的距离不变', async ({
      browser,
    }) => {
      for (const viewport of [
        { width: 390, height: 844 },
        { width: 1440, height: 900 },
      ]) {
        const { skeleton, filled, skeletonText, filledText } = await measure(
          browser,
          homeUrl(home),
          viewport,
        )
        expect(skeleton, `${viewport.width}px`).not.toBeNull()
        expect(filled, `${viewport.width}px`).toEqual(skeleton)
        // 骨架不含日期数字；填入后有当年年份与当日干支 / Universal Day
        expect(skeletonText).not.toMatch(/\d/)
        expect(filledText).toContain(String(new Date().getFullYear()))
        expect(filledText).toMatch(
          home.east
            ? /[甲乙丙丁戊己庚辛壬癸][子丑寅卯辰巳午未申酉戌亥]/
            : /Universal Day (?:[1-9]|11|22)\b/,
        )
      }
    })
  })
}

test('首屏次要链接是页内锚点，滚动到样例报告', async ({ page }) => {
  await page.goto('/')
  await page.locator('main a[href="#sample"]').click()
  await expect(page).toHaveURL((url) => url.pathname === '/' && url.hash === '#sample')
  await expect(page.locator('#sample')).toBeInViewport()
})
