import { expect, test } from '@playwright/test'
import type { BirthInput } from '@xuanxue/bazi'
import { computeYearly } from '../src/features/east-content/yearly-tool/compute.ts'

const dates = [
  { year: 1999, month: 12, day: 31 },
  { year: 2000, month: 1, day: 1 },
  { year: 2000, month: 2, day: 29 },
  { year: 1984, month: 2, day: 4 },
  { year: 1992, month: 8, day: 18 },
  { year: 2023, month: 2, day: 15, calendar: 'lunar', isLeapMonth: true },
  { year: 2020, month: 4, day: 1, calendar: 'lunar', isLeapMonth: true },
] as const
const times = [null, { hour: 0, minute: 0 }, { hour: 23, minute: 59 }, { hour: 10, minute: 30 }]
const inputs: BirthInput[] = dates.flatMap((date) =>
  times.flatMap((time) =>
    (['male', 'female'] as const).map(
      (gender): BirthInput => ({
        calendar: 'solar',
        ...date,
        time,
        gender,
        location: { city: 'beijing' },
        trueSolarTime: gender === 'female',
      }),
    ),
  ),
)

test('流年页后台线程逐项复现直接计算结果，含闰月、子时、跨年与未知时辰', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000)
  const url = new URL('/zh-hans/2027流年', baseURL)
  url.hostname = 'east.localhost'
  await page.goto(url.href)
  await page.waitForSelector('html[data-hydrated]')
  // 通过开发服务器走页面实际使用的 Worker 入口，验证跨线程传递后的完整结果。
  const client = '/src/features/east-content/yearly-tool/compute-in-worker.ts'
  for (const input of inputs) {
    const result = await page.evaluate(
      async ({ client, input }) => (await import(client)).computeInWorker(input),
      { client, input },
    )
    expect(result, JSON.stringify(input)).toEqual(await computeYearly(input))
  }
  await page.fill('input[name=year]', '1992')
  await page.fill('input[name=month]', '2')
  await page.fill('input[name=day]', '30')
  await page.fill('[data-part=hour]', '10')
  await page.fill('[data-part=minute]', '30')
  const submit = page.locator('form button[type=submit]')
  await submit.click()
  await expect(page.locator('input[name=day]')).toHaveAttribute('aria-invalid', 'true')
  await page.fill('input[name=day]', '18')
  const worker = page.waitForEvent('worker')
  await submit.click()
  await worker
  await expect(page.getByTestId('yearly-ganzhi')).toBeVisible()
})
