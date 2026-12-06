import { expect, type Page, test } from '@playwright/test'
import { defaultBirthValues, toShareInput } from '../src/features/tools/bazi/birth-form-state.ts'
import { encodeShareInput } from '../src/features/tools/share.ts'

// 停在工具页时再打开另一条 `#r=` 链接（浏览器只改片段）：表单与结果要跟着最新的有效链接一起变，
// 无效链接两者都不动（openspec 审查 #374 第 1 轮 3–5）。
const HYDRATED = { waitUntil: 'networkidle' } as const
const hash = (input: Record<string, unknown>) => `#r=${encodeShareInput(input)}`

async function openInPage(page: Page, path: string, fragment: string) {
  await page.evaluate((href) => {
    const link = document.createElement('a')
    link.href = href
    link.id = 'switch-link'
    link.textContent = 'switch'
    document.getElementById('switch-link')?.remove()
    document.body.prepend(link)
  }, `${path}${fragment}`)
  await page.locator('#switch-link').click()
}

async function expectDate(page: Page, name: string, [year, month, day]: [string, string, string]) {
  const field = page.locator(`[data-field="${name}"]`)
  await expect(field.locator('[data-part="year"]')).toHaveValue(year)
  await expect(field.locator('[data-part="month"]')).toHaveValue(month)
  await expect(field.locator('[data-part="day"]')).toHaveValue(day)
}

for (const path of ['/numerology-calculator', '/es/calculadora-numerologia'])
  test(`数字命理完整计算器 ${path}：换档案链接后日期控件与结果一起更新`, async ({ page }) => {
    await page.goto(path, HYDRATED)
    await openInPage(page, path, hash({ date: '1988-04-23' }))
    await expectDate(page, 'birthDate', ['1988', '04', '23'])
    // 1+9+8+8+4+2+3 = 35 → 8
    await expect(page.locator('#life-path')).toContainText('8')
    await openInPage(page, path, hash({ date: '1990-05-15' }))
    await expectDate(page, 'birthDate', ['1990', '05', '15'])
  })

test('Life Path 与配对计算器：分享链接同样写回日期控件', async ({ page }) => {
  await page.goto('/life-path-number', HYDRATED)
  await openInPage(page, '/life-path-number', hash({ date: '1988-04-23' }))
  await expectDate(page, 'birthDate', ['1988', '04', '23'])
  await page.goto('/life-path-compatibility', HYDRATED)
  await openInPage(
    page,
    '/life-path-compatibility',
    hash({ first: '1988-04-23', second: '1990-05-15' }),
  )
  await expectDate(page, 'first', ['1988', '04', '23'])
  await expectDate(page, 'second', ['1990', '05', '15'])
})

const east = (baseURL: string | undefined, path: string) => {
  const url = new URL(path, baseURL ?? 'http://localhost:3000')
  url.hostname = 'east.localhost'
  return url.href
}
const GUNGHAP = [
  `/zh-hant/${encodeURI('八字合盤')}`,
  `/zh-hans/${encodeURI('八字合盘')}`,
  `/ko/${encodeURI('사주궁합')}`,
  `/ja/${encodeURI('四柱推命相性')}`,
  '/bazi-compatibility',
]
const person = (prefix: string, values: Partial<ReturnType<typeof defaultBirthValues>>) =>
  toShareInput({ ...defaultBirthValues('zh-Hant'), place: 'taipei', ...values }, prefix)

for (const path of GUNGHAP)
  test(`合盘 ${decodeURI(path)}：已有结果时打开摘要分享链接，以链接的分数为准`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(90_000)
    const people = hash({
      ...person('a_', { year: '1990', month: '5', day: '15', time: '10:30', gender: 'male' }),
      ...person('b_', { year: '1992', month: '8', day: '8', time: '08:00', gender: 'female' }),
    })
    await page.goto(east(baseURL, `${path}${people}`), HYDRATED)
    const score = page.locator('#score [data-score]')
    await expect(score).toBeVisible({ timeout: 30_000 })
    const computed = await score.getAttribute('data-score')
    const target = computed === '99' ? 98 : 99
    await openInPage(
      page,
      path,
      hash({ compat: 2, score: target, base: target, items: '', scenario: 'general' }),
    )
    await expect(score).toHaveAttribute('data-score', String(target))
  })

test('西方星盘：无效链接（缺出生地）不改表单也不动已有星盘', async ({ page }) => {
  test.setTimeout(90_000)
  const path = '/birth-chart'
  const tokyo = {
    date: '1988-04-23',
    time: '14:30',
    lat: 35.6895,
    lon: 139.6917,
    tz: 'Asia/Tokyo',
    place: 'Tokyo',
    house: 'placidus',
  }
  await page.goto(`${path}${hash(tokyo)}`, HYDRATED)
  const result = page.locator('#result')
  await expect(result).toContainText('Your birth chart', { timeout: 30_000 })
  const before = await result.innerText()
  await openInPage(page, path, hash({ date: '1991-04-23', time: '14:30', house: 'placidus' }))
  await page.waitForTimeout(1_000)
  await expectDate(page, 'date', ['1988', '04', '23'])
  expect(await result.innerText()).toBe(before)
  const paris = { ...tokyo, lat: 48.8566, lon: 2.3522, tz: 'Europe/Paris', place: 'Paris' }
  await openInPage(page, path, hash(paris))
  await expectDate(page, 'date', ['1988', '04', '23'])
  await expect(async () => expect(await result.innerText()).not.toBe(before)).toPass({
    timeout: 30_000,
  })
})
