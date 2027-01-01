import { expect, test } from '@playwright/test'
import { encodeReading } from '@xuanxue/tarot'
import { encodeShareInput } from '../src/features/tools/share.ts'
import { message } from './fixtures.ts'
import { chooseOption } from './select.ts'
import { stubTurnstile } from './turnstile.ts'

// API 的确认与投递由 growth 集成测试覆盖；这里验证真实页面的结果接线与三语表单。
// Life Path 与八字在关键词 URL 上（openspec separate-landing-homepage design.md D1），不在语言首页。
const scenarios = [
  {
    locale: 'en',
    path: '/life-path-number',
    sourceTool: 'life-path',
    share: { date: '1987-11-29' },
    result: { kind: 'numerology', lifePath: 11 },
    label: 'Career',
  },
  {
    locale: 'zh-Hant',
    path: `/zh-hant/${encodeURI('八字排盤')}`,
    sourceTool: 'bazi',
    share: { year: '1990', month: '5', day: '15', time: '10:30' },
    result: { kind: 'bazi', dayMaster: 'geng' },
    label: '事業',
  },
  {
    locale: 'ko',
    path: `/ko/${encodeURI('타로')}/오늘의-카드`,
    sourceTool: 'tarot-daily',
    share: {
      reading: encodeReading({ spread: 'daily', cards: [{ cardId: 'major-00', reversed: false }] }),
    },
    result: { kind: 'tarot', cards: [{ cardId: 'major-00', reversed: false }] },
    label: '직업',
  },
]

for (const scenario of scenarios)
  test(`${scenario.locale} 结果后可提交来源、主题与结果摘要`, async ({ page }) => {
    await stubTurnstile(page)
    const verification: string[] = []
    page.on('request', (request) => {
      if (request.url().includes('challenges.cloudflare.com')) verification.push(request.url())
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(scenario.path, { waitUntil: 'networkidle' })
    await expect(page.locator('[data-slot="reading-optin"]')).toHaveCount(0)
    await page.goto(`${scenario.path}#r=${encodeShareInput(scenario.share)}`, {
      waitUntil: 'networkidle',
    })
    // hash-only 导航不会重新挂载页面，重载以模拟邮件中的新访问。
    await page.reload({ waitUntil: 'networkidle' })
    const card = page.locator('[data-slot="reading-optin"]')
    await expect(card).toBeVisible()
    await expect(card.locator('option[value="career"]')).toHaveText(scenario.label)
    await expect(card.getByRole('button')).toBeEnabled()
    // 打开结果页、看到订阅卡都不联系验证服务，预下载也不行；只有登录、注册、找回密码页提前下载
    expect(verification).toEqual([])
    await expect(card.getByTestId('turnstile')).toHaveCount(0)
    // 三种字段都能以聚焦启动验证；填写前即可挂载小组件。
    const firstField = { en: 'name', 'zh-Hant': 'email', ko: 'topic' }[scenario.locale]
    // 主题是 @xuanxue/ui 的 Select：可聚焦的是 combobox 触发器，不是带 name 的隐藏原生控件
    await (firstField === 'topic'
      ? card.getByRole('combobox')
      : card.locator(`[name="${firstField}"]`)
    ).focus()
    await expect(card.getByTestId('turnstile')).toBeVisible()
    await card.locator('input[name="email"]').fill('reader@example.test')
    await card.locator('input[name="name"]').fill('Reader')
    await chooseOption(card.getByRole('combobox'), { value: 'career' })
    let submission: unknown
    await page.route('**/api/newsletter', async (route) => {
      submission = route.request().postDataJSON()
      await route.fulfill({ json: { ok: true } })
    })
    await card.getByRole('button').click()
    // 成功后卡片里只剩订阅结果这一条状态：先等人机验证组件与它的「验证完成后即可继续」一起收起，否则一瞬间有两个 status
    await expect(card.getByTestId('turnstile')).toHaveCount(0)
    await expect(card.getByRole('status')).toHaveText(message('optin_success', scenario.locale))
    expect(submission).toMatchObject({
      email: 'reader@example.test',
      reading: {
        name: 'Reader',
        sourceTool: scenario.sourceTool,
        locale: scenario.locale,
        topic: 'career',
        result: scenario.result,
      },
    })
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
  })
