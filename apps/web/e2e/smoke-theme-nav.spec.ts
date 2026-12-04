import { expect, type Page, test } from '@playwright/test'
import { hydrated } from './fixtures.ts'

// 合并前冒烟（playwright.smoke.config.ts）：主题切换刷新保留、手机导航面板 Esc 与点外部关闭。
// 这两类只在夜间完整端到端里时曾晚一天才发现回归；页头与主题按钮在页面脚本就绪（水合）前就可用，
// 所以「就绪后」和「就绪前」各守一遍。逐页的页头规则见 visual-rules.spec.ts，首帧主题见 theme.spec.ts。

const html = (page: Page) => page.locator('html')
const east = (path: string) => {
  const url = new URL(path, test.info().project.use.baseURL)
  url.hostname = 'east.localhost'
  return url.href
}
const west = (path: string) => new URL(path, test.info().project.use.baseURL).href
// 主题切换在页脚设置行与手机导航面板里各有一组，只取当前可见的一组
const option = (page: Page, value: string) =>
  page.locator(`[data-theme-option="${value}"]`).filter({ visible: true })
const mobileNavPanel = (page: Page) =>
  page.locator('header').first().locator('details:not(details details)').last()
// 冒烟默认不录 trace；这份用例失败时保留，偶发失败能直接看当时的页面。不录测试源码（sources: false）：
// 同一报告里的测试文件与夹具含固定测试口令（e2e/fixtures.ts），不能随失败产物上传
test.use({ trace: { mode: 'retain-on-failure', sources: false } })

/** 拦掉全部外部脚本：页面不水合，只剩服务端输出与 <head> 内联脚本（刚加载、脚本还没就绪的那段时间） */
const blockScripts = (page: Page) =>
  page.route('**/*', (route) =>
    route.request().resourceType() === 'script' ? route.abort() : route.continue(),
  )

/**
 * 点外部的落点核对：落点上的元素必须在 #main 正文内（正文外的遮挡层会被拦下），且本身不是也不在可交互控件或菜单里。
 * 合格返回 null，否则返回命中元素的说明。
 */
async function outsideClickProblem(page: Page, x: number, y: number) {
  return page.evaluate(
    ([px, py]) => {
      const element = document.elementFromPoint(px, py)
      if (!element || !document.getElementById('main')?.contains(element))
        return `不在 #main 正文内：${element?.outerHTML.slice(0, 120) ?? '（没有元素）'}`
      const interactive = element.closest(
        'a,button,input,select,textarea,summary,label,details,dialog,[contenteditable],[tabindex]:not([tabindex="-1"]),' +
          '[role=button],[role=link],[role=menuitem],[role=tab],[role=checkbox],[role=switch],[role=option],[role=dialog]',
      )
      return interactive ? interactive.outerHTML.slice(0, 120) : null
    },
    [x, y] as const,
  )
}

test('主题三种模式可切换并在刷新后保留（东方站，页面可交互后操作）', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto(east('/'))
  await hydrated(page)
  await expect(option(page, 'system')).toHaveAttribute('aria-pressed', 'true')
  await expect(html(page)).not.toHaveClass(/\bdark\b/)

  await option(page, 'dark').click()
  await expect(html(page)).toHaveClass(/\bdark\b/)
  await page.reload()
  await hydrated(page)
  await expect(html(page)).toHaveClass(/\bdark\b/)
  await expect(option(page, 'dark')).toHaveAttribute('aria-pressed', 'true')

  // 浅色偏好优先于系统深色
  await page.emulateMedia({ colorScheme: 'dark' })
  await option(page, 'light').click()
  await expect(html(page)).not.toHaveClass(/\bdark\b/)
  await page.reload()
  await hydrated(page)
  await expect(html(page)).not.toHaveClass(/\bdark\b/)
  await expect(option(page, 'light')).toHaveAttribute('aria-pressed', 'true')

  // 跟随系统：随系统设置变化
  await option(page, 'system').click()
  await expect(html(page)).toHaveClass(/\bdark\b/)
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(html(page)).not.toHaveClass(/\bdark\b/)
  await page.reload()
  await hydrated(page)
  await expect(option(page, 'system')).toHaveAttribute('aria-pressed', 'true')
  expect(await page.evaluate(() => localStorage.getItem('theme'))).toBeNull()
})

for (const [site, url] of [
  ['东方站', () => east('/zh-hant')],
  ['西方站', () => west('/')],
] as const) {
  for (const ready of [true, false])
    test(`${site}手机导航面板：${ready ? '页面可交互后' : '页面脚本就绪前'} Esc 与点外部都能关闭`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      if (!ready) await blockScripts(page)
      await page.goto(url())
      if (ready) await hydrated(page)
      else await expect(html(page)).not.toHaveAttribute('data-hydrated')
      const details = mobileNavPanel(page)
      const summary = details.locator(':scope > summary')
      const link = details.locator('nav a').first()

      await summary.click()
      await expect(link).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(link).toBeHidden()
      await expect(summary).toBeFocused()

      await summary.click()
      await expect(link).toBeVisible()
      // 点正文左上角的页边（面板左右各缩进 12px、正文有 16px 页边）。点之前核对落点上的元素本身：
      // 不在任何菜单里、不是也不在可交互控件里（不只是没被遮挡），否则报出命中的元素；点之后地址不变、面板收起
      const main = page.locator('#main')
      const box = await main.boundingBox()
      if (!box) throw new Error('#main 不可见')
      const hit = await outsideClickProblem(page, box.x + 4, box.y + 4)
      expect(hit, '点外部的落点要是 #main 正文里不可交互的元素').toBeNull()
      const before = page.url()
      await page.mouse.click(box.x + 4, box.y + 4)
      await expect(link).toBeHidden()
      await expect(details).not.toHaveAttribute('open', '')
      expect(page.url()).toBe(before)
    })
}

test('另一标签页在本页就绪前改了主题：本页接管后显示新主题', async ({ context }) => {
  const first = await context.newPage()
  await first.emulateMedia({ colorScheme: 'light' })
  await first.goto(east('/'))
  await hydrated(first)

  // 第二页的页面脚本先扣住不放：只有首帧脚本执行过（读到的是「跟随系统」）
  const second = await context.newPage()
  await second.emulateMedia({ colorScheme: 'light' })
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await second.route('**/*', async (route) => {
    if (route.request().resourceType() === 'script') await gate
    await route.continue()
  })
  await second.goto(east('/zh-hant'), { waitUntil: 'commit' })
  await expect(html(second)).toHaveAttribute('data-theme-pref', 'system')

  await option(first, 'dark').click()
  await expect(html(first)).toHaveClass(/\bdark\b/)
  release()
  await hydrated(second)
  await expect(html(second)).toHaveClass(/\bdark\b/)
  await expect(option(second, 'dark')).toHaveAttribute('aria-pressed', 'true')
})

test('焦点在正文输入框时按 Esc：页头菜单不抢焦点', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(west('/numerology-calculator'))
  await hydrated(page)
  const menu = page.locator('header').first().locator('nav details').first()
  await menu.locator(':scope > summary').click()
  await expect(menu).toHaveAttribute('open', '')
  const input = page.getByRole('textbox', { name: 'Full name' })
  await input.focus()
  await page.keyboard.press('Escape')
  await expect(input).toBeFocused()
})

test('手机导航面板里再打开语言菜单，Esc 一次关闭两层、焦点只归还一次到导航按钮', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(east('/zh-hant'))
  await hydrated(page)
  const details = mobileNavPanel(page)
  const summary = details.locator(':scope > summary')
  await summary.click()
  const language = details.locator('details').first()
  await language.locator(':scope > summary').click()
  await expect(language).toHaveAttribute('open', '')
  await language.locator('a').first().focus()
  await page.evaluate(() => {
    const target = window as Window & { focusLog?: string[] }
    target.focusLog = []
    document.addEventListener('focusin', (event) =>
      target.focusLog?.push((event.target as HTMLElement).outerHTML.slice(0, 40)),
    )
  })
  await page.keyboard.press('Escape')
  await expect(details).not.toHaveAttribute('open', '')
  await expect(language).not.toHaveAttribute('open', '')
  await expect(summary).toBeFocused()
  expect(
    await page.evaluate(() => (window as Window & { focusLog?: string[] }).focusLog),
  ).toHaveLength(1)
})

test('点外部的落点核对能拦下正文外的遮挡层和正文里的控件', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(west('/'))
  const box = await page.locator('#main').boundingBox()
  if (!box) throw new Error('#main 不可见')
  expect(await outsideClickProblem(page, box.x + 4, box.y + 4)).toBeNull()
  await page.evaluate(() => {
    const button = document.createElement('button')
    button.style.cssText = 'display:block;width:40px;height:40px'
    document.getElementById('main')?.prepend(button)
  })
  expect(await outsideClickProblem(page, box.x + 4, box.y + 4)).toMatch(/^<button/)
  await page.evaluate(() => {
    const layer = document.createElement('div')
    layer.style.cssText = 'position:fixed;inset:0;z-index:50'
    document.body.append(layer)
  })
  expect(await outsideClickProblem(page, box.x + 4, box.y + 4)).toMatch(/^不在 #main 正文内/)
})
