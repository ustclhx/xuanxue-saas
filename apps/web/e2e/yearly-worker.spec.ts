import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

import { inputs } from '../test/fixtures/yearly-inputs.ts'

// 第 1 轮同步实现生成的固定结果（与 compute-in-worker.test.ts 共用）
const expected: unknown[] = JSON.parse(
  readFileSync(new URL('../test/fixtures/yearly-expected.json', import.meta.url), 'utf8'),
)

declare global {
  interface Window {
    __yearlyReplies?: number
  }
}

test('流年页后台线程逐项复现第 1 轮同步结果，含闰月、子时、跨年与未知时辰', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000)
  // 记录线程回复的计算结果条数，区分线程回复与页面回退
  await page.addInitScript(() => {
    const Native = window.Worker
    window.__yearlyReplies = 0
    window.Worker = class extends Native {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args)
        this.addEventListener('message', (event: MessageEvent) => {
          if (event.data && typeof event.data === 'object' && 'result' in event.data)
            window.__yearlyReplies = (window.__yearlyReplies ?? 0) + 1
        })
      }
    }
  })
  const url = new URL('/zh-hans/2027流年', baseURL)
  url.hostname = 'east.localhost'
  const preheated = page.waitForEvent('worker')
  await page.goto(url.href)
  await page.waitForSelector('html[data-hydrated]')
  await preheated
  // 通过开发服务器走页面实际使用的 Worker 入口，验证跨线程传递后的完整结果。
  const client = '/src/features/east-content/yearly-tool/compute-in-worker.ts'
  for (const [index, input] of inputs.entries()) {
    const { result, replies } = await page.evaluate(
      async ({ client, input }) => {
        const before = window.__yearlyReplies ?? 0
        const result = await (await import(client)).computeInWorker(input)
        return { result, replies: (window.__yearlyReplies ?? 0) - before }
      },
      { client, input },
    )
    expect(replies, `线程回复 ${JSON.stringify(input)}`).toBe(1)
    expect(JSON.parse(JSON.stringify(result)), JSON.stringify(input)).toEqual(expected[index])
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
  const replies = await page.evaluate(() => window.__yearlyReplies ?? 0)
  await submit.click()
  await worker
  await expect(page.getByTestId('yearly-ganzhi')).toBeVisible()
  expect(await page.evaluate(() => window.__yearlyReplies ?? 0)).toBe(replies + 1)
})
