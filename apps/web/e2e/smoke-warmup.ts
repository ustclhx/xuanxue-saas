import { chromium, expect, type FullConfig } from '@playwright/test'

/**
 * 预热开发服务器：打开一个工具页并等它水合。冷启动时首个页面要编译模块、预构建依赖，慢机器上会超过用例里的
 * 等待上限；合并前冒烟分成两份后，每份都有自己的「第一条用例」，所以放在用例之前统一做。
 */
export default async function warmup(config: FullConfig) {
  const baseURL = config.projects[0]?.use.baseURL
  if (!baseURL) throw new Error('预热需要 baseURL')
  const origin = new URL(baseURL).origin
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    )
    await page.goto(`${origin}/life-path-number`, { timeout: 120_000 })
    await expect(page.locator('html[data-hydrated]'), '开发服务器预热').toBeAttached({
      timeout: 120_000,
    })
  } finally {
    await browser.close()
  }
}
