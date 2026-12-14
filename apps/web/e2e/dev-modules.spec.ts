import { expect, type Page, test } from '@playwright/test'
import { hydrated } from './fixtures.ts'

/**
 * Nightly #448：本地 dev 下客户端按根路径请求 apps/web 下 src 以外的模块（content/、.content-collections/），
 * 被 run_worker_first 交给 Worker 后得到 404 页，黄历内容集合与토정비결解读只在 dev 里加载失败。
 * 路由规则由 scripts/dev-module-routing.test.ts 守着；这里在真实开发服务器上打开这两页，确认模块都加载成功。
 */
function failedModules(page: Page) {
  const failed: string[] = []
  page.on('response', (response) => {
    const url = new URL(response.url())
    if (response.status() >= 400 && !url.pathname.startsWith('/_serverFn/'))
      failed.push(`${response.status()} ${url.pathname}`)
  })
  page.on('pageerror', (error) => {
    if (/dynamically imported module/i.test(error.message)) failed.push(error.message.slice(0, 200))
  })
  page.on('console', (message) => {
    if (message.type() === 'error' && /dynamically imported module/i.test(message.text()))
      failed.push(message.text().slice(0, 200))
  })
  return failed
}

test('黄历页的内容集合在客户端加载成功', async ({ page }) => {
  test.setTimeout(90_000)
  const failed = failedModules(page)
  await page.goto(`/zh-hans/${encodeURI('黄历')}?date=2027-02-04`)
  await hydrated(page)
  // 内容集合模块在水合后按需加载；等网络空闲再判断
  await page.waitForLoadState('networkidle')
  expect(failed).toEqual([])
})

test('토정비결分享结果的解读在客户端加载成功', async ({ page }) => {
  test.setTimeout(90_000)
  const failed = failedModules(page)
  await page.goto(`/ko/${encodeURI('토정비결')}?gwae=111&year=2027`)
  await hydrated(page)
  await expect(page.locator('#result > *')).not.toHaveCount(0)
  await page.waitForLoadState('networkidle')
  expect(failed).toEqual([])
})
