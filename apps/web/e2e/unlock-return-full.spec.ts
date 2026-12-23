import { expect, type Page, test } from '@playwright/test'
import { encodeShareInput } from '../src/features/tools/share.ts'
import { fillDate } from './date-field.ts'
import { hydrated, message, signOutFromAccountMenu } from './fixtures.ts'
import { signedInVisitor } from './session-fixture.ts'
import { stubTurnstile } from './turnstile.ts'
import {
  choosePack,
  expectInside,
  KEYBOARD,
  LIFE_PATH,
  numerologyResult,
  origin,
  PHONE,
  paymentPage,
  toolForm,
  unlockButton,
  yearlyResult,
} from './unlock-return-steps.ts'

// 事项 391：「点解锁 → 登录 / 付款 → 回来」的其余情形，由 playwright.unlock-return.config.ts 在夜间运行；
// 最关键的四条在 unlock-return.spec.ts，随合并前冒烟运行。

test.use({ viewport: PHONE, hasTouch: true })

test('从登录页按返回键、页面从浏览器缓存原样回来：解锁按钮恢复可点', async ({ page }) => {
  await yearlyResult(page)
  // 测试浏览器关闭了前进后退缓存：登录页返回 204 时浏览器留在原页，再派发缓存恢复事件，与真实顺序相同
  await page.route('**/login?**', (route) => route.fulfill({ status: 204 }))
  const leaving = page.waitForRequest('**/login?**')
  await unlockButton(page).click()
  await leaving
  await expect(unlockButton(page)).toHaveText(message('readings_unlock_redirecting', 'ja'))
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })),
  )
  await expect(unlockButton(page)).toBeEnabled()
  await expect(unlockButton(page)).not.toHaveText(message('readings_unlock_redirecting', 'ja'))
})

test('从「问 AI」去登录后按返回键：上方内容陆续加载完，按钮仍在视口内', async ({ page }) => {
  await stubTurnstile(page)
  await page.goto(LIFE_PATH)
  await hydrated(page)
  await fillDate(page, message('numerology_date_label'), '1994-11-08')
  await page.locator('main form button[type="submit"]').first().click()
  const ask = page.getByTestId('ask-ai-button')
  await expect(ask).toBeEnabled({ timeout: 20_000 })
  await ask.click()
  await expect(page).toHaveURL(/\/login\?redirect=/)
  await page.goBack()
  await expect(ask).toBeFocused({ timeout: 20_000 })
  await expect(unlockButton(page)).toBeVisible()
  await page.waitForTimeout(500)
  await expectInside(page, ask, '问 AI 按钮')
})

test('回来途中访客已自己滚动：页面不再移动', async ({ page, context, baseURL }) => {
  await stubTurnstile(page)
  await yearlyResult(page)
  await unlockButton(page).click()
  await expect(page).toHaveURL(/\/ja\/login\?redirect=/)
  const back = new URL(page.url()).searchParams.get('redirect') ?? ''
  await signedInVisitor(context, origin(baseURL))
  await page.addInitScript(() =>
    document.addEventListener('DOMContentLoaded', () =>
      window.dispatchEvent(new WheelEvent('wheel', { deltaY: 40 })),
    ),
  )
  await page.goto(back)
  await expect(page.getByTestId('reading-pack').first()).toBeVisible({ timeout: 20_000 })
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => window.scrollY)).toBeLessThan(200)
})

test('地址里的输入无法识别：很快退回正常表单', async ({ page }) => {
  await page.goto(`${LIFE_PATH}#r=${encodeShareInput({ date: '1990-02-30' })}`)
  await hydrated(page)
  await expect(page.locator('main form button[type="submit"]')).toBeVisible()
  expect(await page.evaluate(() => 'restoring' in document.documentElement.dataset)).toBe(false)
})

test.describe('去付款再按返回键', () => {
  const name = (page: Page) => toolForm(page).locator('input[name="name"]')
  test.beforeEach(async ({ page, context, baseURL }) => {
    await signedInVisitor(context, origin(baseURL))
    await paymentPage(page)
    await numerologyResult(page, 'Ada Lovelace', '1990-02-03')
  })

  test('重新加载后再选同一个积分包：付款替身只有一单', async ({ page }) => {
    const order = await choosePack(page)
    expect(order).toMatch(/^smoke:/)
    await page.goBack()
    await expect(name(page)).toHaveValue(/^ada lovelace$/i, { timeout: 20_000 })
    expect(await choosePack(page)).toBe(order)
  })

  test('从浏览器缓存原样回来再选同一个积分包：付款替身只有一单', async ({ page }) => {
    // 付款页返回 204 时浏览器留在原页，再派发缓存恢复事件，与真实顺序相同
    await page.route('**/billing-return?**', (route) => route.fulfill({ status: 204 }))
    const order = await choosePack(page)
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })),
    )
    await expect(page.getByTestId('reading-pack').first()).toBeVisible()
    expect(await choosePack(page)).toBe(order)
  })

  test('同一工具先后两次去付款：各自返回时只看到各自填的内容', async ({ page }) => {
    await choosePack(page)
    await numerologyResult(page, 'Grace Hopper', '1906-12-09')
    await choosePack(page)
    await page.goBack()
    await expect(name(page)).toHaveValue(/^grace hopper$/i, { timeout: 20_000 })
    await page.goBack()
    await page.goBack()
    await expect(name(page)).toHaveValue(/^ada lovelace$/i, { timeout: 20_000 })
  })

  test('退出登录后按返回键：正常的空白表单', async ({ page }) => {
    await choosePack(page)
    await page.goto('/pricing')
    await signOutFromAccountMenu(page, 'Fixture Visitor')
    // 一直按返回键，直到退回工具页
    await expect(async () => {
      await page.goBack({ waitUntil: 'commit' })
      expect(new URL(page.url()).pathname).toBe('/numerology-calculator')
    }).toPass()
    await hydrated(page)
    await expect(name(page)).toBeVisible()
    await expect(name(page)).toHaveValue('')
    await expect(page.locator('#life-path')).toHaveCount(0)
  })

  test('超过 30 分钟再返回：正常的空白表单', async ({ page }) => {
    await choosePack(page)
    await page.evaluate(() => {
      for (const key of Object.keys(sessionStorage).filter((key) => key.includes('unlock-return')))
        sessionStorage.setItem(
          key,
          JSON.stringify({ ...JSON.parse(sessionStorage.getItem(key) ?? ''), expiresAt: 1 }),
        )
    })
    await page.goBack()
    await hydrated(page)
    await expect(name(page)).toBeVisible()
    await expect(name(page)).toHaveValue('')
  })
})

test('付款后等待到账时访客点了别处：之后不再滚动，也不抢走焦点', async ({
  page,
  context,
  baseURL,
}) => {
  await signedInVisitor(context, origin(baseURL))
  await numerologyResult(page, 'Ada Lovelace', '1990-02-03')
  // 不拦付款替身：它直接跳回成功地址；没有到账通知，页面一直在等
  await unlockButton(page).click()
  await page.getByTestId('reading-pack').first().click()
  await expect(unlockButton(page)).toHaveText(message('readings_unlock_confirming'), {
    timeout: 30_000,
  })
  const field = toolForm(page).locator('input[name="name"]')
  await field.click()
  const before = await page.evaluate(() => window.scrollY)
  // 其间轮询 3 次以上，页面内容仍在变化
  await page.waitForTimeout(7_000)
  expect(await page.evaluate(() => window.scrollY)).toBe(before)
  await expect(field).toBeFocused()
})

for (const [path, field] of [
  ['/login', 'auth_password'],
  ['/register', 'auth_password'],
  ['/forgot-password', 'auth_email'],
] as const)
  test(`${path}：键盘弹出后正在填写的输入框与提交按钮一起可见`, async ({ page }) => {
    await stubTurnstile(page)
    await page.goto(path)
    await hydrated(page)
    const input = page.getByLabel(message(field), { exact: true }).first()
    await input.focus()
    await page.setViewportSize(KEYBOARD)
    await expectInside(page, input, '输入框')
    await expectInside(page, page.locator('main form button[type="submit"]'), '提交按钮')
  })

test.describe('浏览器语言与页面不同', () => {
  test.use({ locale: 'es-ES' })
  test('语言提示不盖住表单的提交按钮，滚过去后才出现', async ({ page }) => {
    await page.goto(LIFE_PATH)
    await hydrated(page)
    const prompt = page.locator('[data-locale-prompt]')
    await expect(prompt).toBeAttached()
    const submit = page.locator('main form button[type="submit"]')
    // 视口底边落在提交按钮下方不远处，提示正好叠在按钮上
    const box = await submit.boundingBox()
    await page.setViewportSize({ width: 390, height: Math.round((box?.y ?? 0) + 70) })
    await expect(prompt).toBeHidden()
    await submit.click({ trial: true })
    await page.evaluate(() => window.scrollBy(0, 700))
    await expect(prompt).toBeVisible()
  })
})
