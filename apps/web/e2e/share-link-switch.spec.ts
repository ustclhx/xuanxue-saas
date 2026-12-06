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

// 第 2 轮审查：无效链接（不存在的日期、错误类型）先整体校验，表单与已有结果都不动
const resultText = (page: Page, selector: string) => page.locator(selector).innerText()

for (const { path, result, fields, valid, invalid } of [
  {
    path: '/numerology-calculator',
    result: '#life-path',
    fields: ['birthDate'],
    valid: { date: '1988-04-23' },
    invalid: { date: '1991-02-30' },
  },
  {
    path: '/es/calculadora-numerologia',
    result: '#life-path',
    fields: ['birthDate'],
    valid: { date: '1988-04-23' },
    invalid: { date: '1991-02-30' },
  },
  {
    path: '/numerology-chart',
    result: 'main',
    fields: ['birthDate'],
    valid: { date: '1988-04-23' },
    invalid: { date: '1991-02-30' },
  },
  {
    path: '/life-path-compatibility',
    result: 'main',
    fields: ['first', 'second'],
    valid: { first: '1988-04-23', second: '1990-05-15' },
    invalid: { first: '1992-08-08', second: '1991-02-30' },
  },
])
  test(`数字命理 ${path}：不存在的日期链接不改表单也不动结果`, async ({ page }) => {
    await page.goto(path, HYDRATED)
    await openInPage(page, path, hash(valid))
    await expectDate(page, fields[0] ?? 'birthDate', ['1988', '04', '23'])
    await page.waitForTimeout(500)
    const before = await resultText(page, result)
    await openInPage(page, path, hash(invalid))
    await page.waitForTimeout(1_000)
    await expectDate(page, fields[0] ?? 'birthDate', ['1988', '04', '23'])
    if (fields[1]) await expectDate(page, fields[1], ['1990', '05', '15'])
    expect(await resultText(page, result)).toBe(before)
  })

for (const path of GUNGHAP)
  test(`合盘 ${decodeURI(path)}：日期不存在的旧格式链接不替换表单、不清掉当前摘要`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(90_000)
    const summary = hash({ compat: 2, score: 99, base: 99, items: '', scenario: 'general' })
    await page.goto(east(baseURL, `${path}${summary}`), HYDRATED)
    const score = page.locator('#score [data-score]')
    await expect(score).toHaveAttribute('data-score', '99', { timeout: 30_000 })
    const yearBefore = await page.locator('input[name="a_year"]').inputValue()
    const broken = hash({
      ...person('a_', { year: '1991', month: '2', day: '30', time: '10:30', gender: 'male' }),
      ...person('b_', { year: '1992', month: '8', day: '8', time: '08:00', gender: 'female' }),
    })
    await openInPage(page, path, broken)
    await page.waitForTimeout(2_000)
    await expect(score).toHaveAttribute('data-score', '99')
    await expect(page.locator('input[name="a_year"]')).toHaveValue(yearBefore)
  })

for (const path of [`/ja/${encodeURI('四柱推命')}`, `/zh-hant/${encodeURI('八字排盤')}`])
  test(`八字 ${decodeURI(path)}：日期不存在的档案链接不改表单也不动命盘`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(90_000)
    const values = (day: string) =>
      hash(
        toShareInput({
          ...defaultBirthValues('ja'),
          year: '1988',
          month: '2',
          day,
          time: '14:30',
          gender: 'female',
          place: 'tokyo',
        }),
      )
    await page.goto(east(baseURL, `${path}${values('23')}`), HYDRATED)
    await expect(page.locator('#pillars')).toContainText('1988', { timeout: 30_000 })
    const before = await page.locator('#pillars').innerText()
    await openInPage(page, path, values('30'))
    await page.waitForTimeout(2_000)
    await expect(page.locator('input[name="day"]').first()).toHaveValue('23')
    expect(await page.locator('#pillars').innerText()).toBe(before)
  })

test('西方星盘：明确传来的错误类型时间与未知宫位制按无效处理，省略可选字段的旧链接照旧可用', async ({
  page,
}) => {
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
  for (const broken of [
    { ...tokyo, date: '1991-04-23', time: 1430 },
    { ...tokyo, date: '1991-04-23', house: 'koch' },
  ]) {
    await openInPage(page, path, hash(broken))
    await page.waitForTimeout(1_000)
    await expectDate(page, 'date', ['1988', '04', '23'])
    expect(await result.innerText()).toBe(before)
  }
  // 旧链接省略时间与宫位制：按无时间、Placidus 出盘
  const { time: _time, house: _house, ...legacy } = { ...tokyo, date: '1991-04-23' }
  await openInPage(page, path, hash(legacy))
  await expectDate(page, 'date', ['1991', '04', '23'])
  await expect(async () => expect(await result.innerText()).not.toBe(before)).toPass({
    timeout: 30_000,
  })
})

test('年份数页：不存在的日期链接不改表单也不清掉结果', async ({ page }) => {
  const path = '/personal-year-number'
  await page.goto(path, HYDRATED)
  await openInPage(page, path, hash({ month: 4, day: 23, year: 2027 }))
  const day = page.locator('input[name="day"]')
  await expect(day).toHaveValue('23')
  await page.waitForTimeout(500)
  const before = await page.locator('main').innerText()
  await openInPage(page, path, hash({ month: 2, day: 30, year: 2027 }))
  await page.waitForTimeout(1_000)
  await expect(day).toHaveValue('23')
  expect(await page.locator('main').innerText()).toBe(before)
})
