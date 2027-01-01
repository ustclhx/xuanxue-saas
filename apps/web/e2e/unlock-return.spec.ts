import { expect, test } from '@playwright/test'
import { hydrated, message } from './fixtures.ts'
import { signedInVisitor } from './session-fixture.ts'
import { stubTurnstile, turnstileEvent } from './turnstile.ts'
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
// 合并前只跑最关键的四条，其余在 unlock-return-full.spec.ts（夜间）。会话直接写库（session-fixture.ts），不经注册页。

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

test('从解锁进入的登录页：键盘弹出后邮箱、人机验证与发送按钮一起可见；不等验证就能点，通过后只发一次', async ({
  page,
}) => {
  await stubTurnstile(page, { manual: true })
  const sent: (string | undefined)[] = []
  await page.route('**/api/auth/email-otp/send-verification-otp', (route) => {
    sent.push(route.request().headers()['x-turnstile-token'])
    return route.fulfill({ json: { success: true } })
  })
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
  await email.fill('reader@example.test')
  await send.click()
  const verifying = page.getByRole('button', { name: message('auth_verifying', 'ja') })
  await expect(verifying).toBeDisabled()
  await expectInside(page, verifying, '验证中的按钮')
  expect(sent).toEqual([])
  await turnstileEvent(page, 'before-interactive-callback')
  await expectInside(
    page,
    page.getByText(message('auth_human_verification_tick_box', 'ja')),
    '勾选提示',
  )
  await turnstileEvent(page, 'callback')
  await expect(page.getByLabel(message('auth_verification_code', 'ja'))).toBeVisible()
  expect(sent).toHaveLength(1)
  expect(sent[0]).toBeTruthy()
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
