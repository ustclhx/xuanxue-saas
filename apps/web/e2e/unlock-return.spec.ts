import { expect, test } from '@playwright/test'
import { hydrated, message } from './fixtures.ts'
import { holdCredits, signedInVisitor } from './session-fixture.ts'
import { stubTurnstile } from './turnstile.ts'
import {
  card,
  choosePack,
  expectInside,
  holdRestore,
  KEYBOARD,
  numerologyResult,
  origin,
  PHONE,
  paymentPage,
  toolForm,
  unlockButton,
  yearlyResult,
} from './unlock-return-steps.ts'

// 事项 391：手机访客「点解锁 → 登录 / 注册 → 回来」。每一步都知道自己在哪、填的东西都在、下一步在眼前。
// 合并前只跑最关键的五条，其余在 unlock-return-full.spec.ts（夜间）。会话直接写库（session-fixture.ts），不经注册页。

test.use({ viewport: PHONE, hasTouch: true })

test('从登录页按返回键、页面重新加载：出生信息、结果与解锁按钮的位置都在', async ({ page }) => {
  await stubTurnstile(page)
  await yearlyResult(page)
  await unlockButton(page).click()
  await expect(page).toHaveURL(/\/ja\/login\?redirect=/)
  const release = await holdRestore(page)
  await page.goBack({ waitUntil: 'commit' })
  // 填写内容只在本标签页里，地址与浏览记录都没有
  await expect(page).not.toHaveURL(/login|#/)
  // 恢复前停在顶部的「正在恢复」，不是旧滚动位置（没有结果时那里是页脚）
  await expect(page.locator('html[data-restoring]')).toBeAttached()
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  release()
  await expect(page.locator('input[name="year"]')).toHaveValue('1994', { timeout: 20_000 })
  await expect(page.locator('input[name="time"]')).toHaveValue('07:20')
  await expect(page.getByTestId('yearly-ganzhi')).toBeVisible()
  await expect(unlockButton(page)).toBeEnabled()
  await expectInside(page, unlockButton(page), '解锁按钮')
  await expect(unlockButton(page)).toBeFocused()
})

test('登录后回来：恢复完成前显示「正在恢复」，之后充值选项在视口内', async ({
  page,
  context,
  baseURL,
}) => {
  await stubTurnstile(page)
  await yearlyResult(page)
  await unlockButton(page).click()
  await expect(page).toHaveURL(/\/ja\/login\?redirect=/)
  const back = new URL(page.url()).searchParams.get('redirect') ?? ''
  await signedInVisitor(context, origin(baseURL))
  const release = await holdRestore(page)
  await page.goto(back, { waitUntil: 'commit' })
  const form = page.locator('main form')
  const label = () => form.evaluate((element) => getComputedStyle(element, '::after').content)
  await expect.poll(label).toContain(message('tools_restoring', 'ja'))
  await expect(form.locator('button[type="submit"]')).toBeHidden()
  release()

  await expect(form.locator('button[type="submit"]')).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('input[name="year"]')).toHaveValue('1994')
  await expectInside(page, page.getByTestId('reading-pack').first(), '第一个积分包')
  await expect(card(page).getByRole('group').first()).toBeFocused()
})

test('登录后积分还在到账：先等，不出现充值选项；到账后自动开始生成', async ({
  page,
  context,
  baseURL,
}) => {
  await stubTurnstile(page)
  let generated = 0
  await page.route('**/api/readings', (route) => {
    generated++
    return route.fulfill({ status: 500, json: {} })
  })
  await yearlyResult(page)
  await unlockButton(page).click()
  await expect(page).toHaveURL(/\/ja\/login\?redirect=/)
  const back = new URL(page.url()).searchParams.get('redirect') ?? ''
  const { userId } = await signedInVisitor(context, origin(baseURL), { justSignedIn: true })
  const release = await holdCredits(userId)
  try {
    await page.goto(back, { waitUntil: 'commit' })
    await expect(unlockButton(page)).toHaveText(message('billing_signup_wait', 'ja'), {
      timeout: 20_000,
    })
    await expect(unlockButton(page)).toBeDisabled()
    // 再读过一次余额仍在等，期间一直没有充值选项
    await page.waitForResponse((response) => response.url().includes('/_serverFn/'))
    await expect(page.getByTestId('reading-pack')).toHaveCount(0)
    expect(generated).toBe(0)
  } finally {
    await release()
  }
  await expect.poll(() => generated, { timeout: 20_000 }).toBe(1)
  await expect(page.getByTestId('reading-pack')).toHaveCount(0)
})

test('从解锁进入的登录页：键盘弹出后邮箱、人机验证与发送按钮一起可见，并说明按钮为何不可点', async ({
  page,
}) => {
  // 人机验证一直不完成，停在按钮不可点的状态
  await page.route('https://challenges.cloudflare.com/**', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: 'window.turnstile={render(){},remove(){}}',
    }),
  )
  await yearlyResult(page)
  await unlockButton(page).click()
  await page.getByRole('button', { name: message('readings_unlock_signin_email', 'ja') }).click()
  await page.setViewportSize(KEYBOARD)
  const email = page.getByLabel(message('auth_email', 'ja'), { exact: true })
  const send = page.getByRole('button', { name: message('auth_send_code', 'ja') })
  await expect(email).toBeFocused()
  await expectInside(page, email, '邮箱输入框')
  await expectInside(page, page.getByTestId('turnstile'), '人机验证')
  await expectInside(page, send, '发送按钮')
  await expect(send).toBeDisabled()
  await expect(page.getByText(message('auth_human_verification_pending', 'ja'))).toBeVisible()
})

test('去付款后换了账号再按返回键：不显示上一个人的姓名、出生日期与结果', async ({
  page,
  context,
  baseURL,
}) => {
  await signedInVisitor(context, origin(baseURL))
  await numerologyResult(page, 'Ada Lovelace', '1990-02-03')
  await paymentPage(page)
  await choosePack(page)
  await signedInVisitor(context, origin(baseURL))
  await page.goBack()
  await hydrated(page)
  await expect(toolForm(page).locator('button[type="submit"]')).toBeVisible()
  await expect(toolForm(page).locator('input[name="name"]')).toHaveValue('')
  await expect(page.locator('[data-part="year"]')).toHaveValue('')
  await expect(page.locator('#life-path')).toHaveCount(0)
  expect(
    await page.evaluate(() => JSON.stringify([history.state, { ...sessionStorage }])),
  ).not.toMatch(/Ada|1990/)
})
