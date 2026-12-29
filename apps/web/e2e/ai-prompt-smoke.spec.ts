import { expect, test } from '@playwright/test'
import { AI_PROMPT_COPY } from '../src/features/ai-prompt/copy.ts'
import {
  BAZI,
  BAZI_RESULT,
  card,
  FROM_AI,
  setup,
  siteOrigin,
  trackedPrompt,
} from './ai-prompt-page.ts'

// 合并前冒烟只留最关键的一条：从 ChatGPT 来的访客出结果后看得到问询、提交后入库且不再出现；其余在夜间的 ai-prompt.spec.ts
const copy = AI_PROMPT_COPY['zh-Hant']

test('从 ChatGPT 进东方站：出结果后问一次，提交入库，之后不再出现', async ({ page, baseURL }) => {
  const origin = siteOrigin(baseURL, 'east')
  await setup(page, origin)
  const prompt = trackedPrompt()
  await page.goto(`${origin}${BAZI}${FROM_AI}${BAZI_RESULT}`)
  await expect(card(page)).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('[data-slot="ai-prompt"] textarea')).not.toBeFocused()

  await card(page).getByLabel(copy.question, { exact: true }).fill(prompt.text)
  await card(page).getByRole('button', { name: copy.submit, exact: true }).click()
  await expect(card(page).getByRole('status')).toHaveText(copy.thanks)
  expect(await prompt.take()).toEqual([
    {
      site: 'east',
      source: 'chatgpt',
      prompt: prompt.text,
      landing_path: BAZI,
      locale: 'zh-Hant',
    },
  ])

  await page.reload()
  await expect(page.locator('#pillars')).toBeVisible({ timeout: 30_000 })
  await page.waitForLoadState('networkidle')
  await expect(card(page)).toHaveCount(0)
})
