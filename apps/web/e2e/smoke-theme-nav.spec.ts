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
/** 拦掉全部外部脚本：页面不水合，只剩服务端输出与 <head> 内联脚本（刚加载、脚本还没就绪的那段时间） */
const blockScripts = (page: Page) =>
  page.route('**/*', (route) =>
    route.request().resourceType() === 'script' ? route.abort() : route.continue(),
  )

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
      // 左侧页边（面板左右各缩进 12px、正文有 16px 页边），点不到链接
      await page.mouse.click(4, 830)
      await expect(link).toBeHidden()
    })
}
