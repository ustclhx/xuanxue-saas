import { randomUUID } from 'node:crypto'
import { expect, type Page, test } from '@playwright/test'
import { AI_PROMPT_COPY } from '../src/features/ai-prompt/copy.ts'
import {
  BAZI,
  BAZI_RESULT,
  card,
  FROM_AI,
  LIFE_PATH,
  LIFE_PATH_RESULT,
  setup,
  siteOrigin,
  trackedPrompt,
} from './ai-prompt-page.ts'
import { fillTimeByName } from './date-field.ts'
import { AUTH_FORM_COPY, hydrated, message, register } from './fixtures.ts'
import { stubTurnstile } from './turnstile.ts'

// AI 引荐问询（openspec add-ai-referral-question）；提交入库的主流程在 ai-prompt-smoke.spec.ts
const zh = AI_PROMPT_COPY['zh-Hant']
const ko = AI_PROMPT_COPY.ko
const TOJEONG_RESULT = `/ko/${encodeURI('토정비결')}?gwae=111&year=2027`

test.setTimeout(90_000)

/** 等按需加载有机会完成后再断言没有卡片 */
async function expectNoCard(page: Page, result: string) {
  await expect(page.locator(result).first()).toBeVisible({ timeout: 30_000 })
  await page.waitForLoadState('networkidle')
  await expect(card(page)).toHaveCount(0)
}

test('填表出结果后才出现；关闭后刷新、换语言、换工具都不再出现', async ({ page, baseURL }) => {
  const origin = siteOrigin(baseURL, 'east')
  await setup(page, origin)
  await page.goto(`${origin}${BAZI}${FROM_AI}`)
  await hydrated(page)
  await expect(card(page)).toHaveCount(0)
  await page.locator('input[name="year"]').first().fill('1990')
  await page.locator('input[name="month"]').first().fill('5')
  await page.locator('input[name="day"]').first().fill('15')
  await fillTimeByName(page, 'time', '10:30')
  await page.getByRole('button', { name: message('bazi_submit', 'zh-Hant'), exact: true }).click()
  await expect(card(page)).toBeVisible()
  await expect(card(page).getByRole('textbox')).not.toBeFocused()

  // 键盘关闭：焦点回到结果区，不丢到页首
  await card(page).getByRole('button', { name: zh.close, exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(card(page)).toHaveCount(0)
  await expect(page.locator('#result')).toBeFocused()

  await page.goto(`${origin}${BAZI}${BAZI_RESULT}`)
  await page.reload()
  await expectNoCard(page, '#pillars')
  await page.goto(`${origin}${TOJEONG_RESULT}`)
  await expectNoCard(page, '#result')
})

test('토정비결也会问；失败保留文字，重试成功', async ({ page, baseURL }) => {
  const origin = siteOrigin(baseURL, 'east')
  await setup(page, origin)
  const prompt = trackedPrompt()
  await page.goto(`${origin}${TOJEONG_RESULT}&utm_source=perplexity`)
  await expect(card(page)).toBeVisible({ timeout: 30_000 })
  const field = card(page).getByLabel(ko.question, { exact: true })
  await field.fill(prompt.text)
  await page.route('**/api/ai-prompt', (route) => route.fulfill({ status: 500 }), { times: 1 })
  const submit = card(page).getByRole('button', { name: ko.submit, exact: true })
  await submit.click()
  await expect(card(page).getByRole('status')).toHaveText(ko.failed)
  await expect(field).toHaveValue(prompt.text)
  await submit.click()
  await expect(card(page).getByRole('status')).toHaveText(ko.thanks)
  expect(await prompt.take()).toMatchObject([{ source: 'perplexity', locale: 'ko' }])
})

test('直接来访不出现；从 AI 进首页、注册登录回来后仍会问', async ({ page, baseURL, browser }) => {
  const origin = siteOrigin(baseURL, 'east')
  await setup(page, origin)
  await page.goto(`${origin}${BAZI}${BAZI_RESULT}`)
  await expectNoCard(page, '#pillars')

  const context = await browser.newContext({ baseURL: origin })
  try {
    const visitor = await context.newPage()
    await setup(visitor, origin)
    await stubTurnstile(visitor)
    await visitor.goto(`/zh-hant${FROM_AI}`)
    await hydrated(visitor)
    await register(
      visitor,
      `ai-prompt-${randomUUID()}@example.test`,
      'AI Prompt',
      AUTH_FORM_COPY['zh-Hant'],
    )
    await visitor.goto(`${BAZI}${BAZI_RESULT}`)
    await expect(card(visitor)).toBeVisible({ timeout: 30_000 })
  } finally {
    await context.close()
  }
})

test('西方站同样来源不出现，接口 404', async ({ page, baseURL }) => {
  const origin = siteOrigin(baseURL, 'west')
  await setup(page, origin)
  await page.goto(`${origin}${LIFE_PATH}${FROM_AI}${LIFE_PATH_RESULT}`)
  await expectNoCard(page, '[data-slot="reading-optin"]')
  const status = await page.evaluate(async () => {
    const response = await fetch('/api/ai-prompt', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'x', locale: 'en' }),
    })
    return response.status
  })
  expect(status).toBe(404)
})
