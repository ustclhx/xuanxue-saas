import { expect, type Page, test } from '@playwright/test'
import { fillDate, fillTime } from './date-field.ts'
import { message } from './fixtures.ts'

// 结果分享图（openspec redesign-home-chart-visuals tasks 7.2、7.3；specs/share-cards）：
// 浏览器本地生成 1080×1350 PNG，生成期间没有携带出生信息或结果的请求，结果出现后断网仍可生成，
// 导出失败时显示可重试的提示且结果与分享链接不受影响。东方站经 east.localhost 访问（features/site/site.ts）。

const HYDRATED = { waitUntil: 'networkidle' } as const

// 分享图按钮与提示按文案键取原文（与页面同一个键），文案改写后用例不必跟着改
const zhHant = (key: string) => message(key, 'zh-Hant')

function eastUrl(path: string): string {
  const url = new URL(path, test.info().project.use.baseURL)
  url.hostname = 'east.localhost'
  return url.href
}

async function chartZhHant(page: Page) {
  // 八字排盤在关键词 URL 上（separate-landing-homepage D1），语言首页是落地页
  await page.goto(eastUrl(`/zh-hant/${encodeURI('八字排盤')}`), HYDRATED)
  await page.getByLabel('年', { exact: true }).fill('1990')
  await page.getByLabel('月', { exact: true }).fill('5')
  await page.getByLabel('日', { exact: true }).fill('15')
  await fillTime(page, '出生時間', '10:30')
  await page.getByRole('button', { name: '立即排盤' }).click()
  await expect(page.getByRole('button', { name: zhHant('share_card_save') })).toBeVisible()
}

/** 读取已生成图片的像素尺寸 */
async function generatedSize(page: Page) {
  const image = page.locator('[data-share-card-ready] img')
  // 本地 vite dev 首次按需编译生成模块较慢，放宽等待
  await expect(image).toBeVisible({ timeout: 20_000 })
  return image.evaluate((element: HTMLImageElement) => ({
    width: element.naturalWidth,
    height: element.naturalHeight,
  }))
}

test('繁中八字：本地生成 1080×1350 分享图，期间没有携带输入或结果的请求', async ({ page }) => {
  await chartZhHant(page)
  const requests: string[] = []
  page.on('request', (request) => requests.push(`${request.url()} ${request.postData() ?? ''}`))
  await page.getByRole('button', { name: zhHant('share_card_save') }).click()
  expect(await generatedSize(page)).toEqual({ width: 1080, height: 1350 })
  await expect(page.getByRole('link', { name: zhHant('share_card_download') })).toHaveAttribute(
    'download',
    'ganjiday-bazi.png',
  )

  await page.getByLabel(zhHant('share_card_include_birth')).check()
  await expect(page.locator('[data-share-card-ready]')).toHaveCount(0)
  await page.getByRole('button', { name: zhHant('share_card_save') }).click()
  expect(await generatedSize(page)).toEqual({ width: 1080, height: 1350 })
  // 输入（出生日期）与结果（干支）都不应出现在任何请求的地址或请求体中
  expect(requests.filter((entry) => /1990|05-15|#r=|%E5%BA%9A|庚/.test(entry))).toEqual([])
})

test('结果出现后断网仍可生成分享图', async ({ page, context }) => {
  await chartZhHant(page)
  // 等待结果出现后的空闲预取完成
  await page.waitForTimeout(2500)
  await page.waitForLoadState('networkidle')
  await context.setOffline(true)
  await page.getByRole('button', { name: zhHant('share_card_save') }).click()
  expect(await generatedSize(page)).toEqual({ width: 1080, height: 1350 })
  await context.setOffline(false)
})

test('画布导出失败时提示重试，结果与分享链接仍可用', async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.toBlob = function toBlob(callback: BlobCallback) {
      callback(null)
    }
  })
  await chartZhHant(page)
  await page.getByRole('button', { name: zhHant('share_card_save') }).click()
  const alert = page.getByRole('alert').filter({ hasText: zhHant('share_card_failed') })
  await expect(alert).toBeVisible()
  await expect(alert.getByRole('button', { name: zhHant('share_card_retry') })).toBeVisible()
  await expect(page.locator('#pillars')).toBeVisible()
  await expect(page.getByLabel('分享連結')).toHaveValue(/#r=/)
})

test('西方站生命灵数：生成分享图', async ({ page }) => {
  await page.goto('/life-path-number', HYDRATED)
  await fillDate(page, 'Date of birth', '1990-05-15')
  await page.getByRole('button', { name: 'Calculate' }).click()
  await page.getByRole('button', { name: message('share_card_save', 'en') }).click()
  expect(await generatedSize(page)).toEqual({ width: 1080, height: 1350 })
  await expect(
    page.getByRole('link', { name: message('share_card_download', 'en') }),
  ).toHaveAttribute('download', 'arcanumber-life-path.png')
})
