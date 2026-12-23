import { expect, type Locator, type Page, test } from '@playwright/test'
import { encodeShareInput } from '../src/features/tools/share.ts'
import { fillDate, fillTimeByName } from './date-field.ts'
import { hydrated, message } from './fixtures.ts'
import { signedInVisitor } from './session-fixture.ts'
import { stubTurnstile } from './turnstile.ts'

// 事项 391：手机访客「点解锁 → 登录 / 注册 → 回来」。每一步都知道自己在哪、填的东西都在、下一步在眼前。
// 详批模型与积分包由 smoke-setup.ts 准备；会话直接写库（session-fixture.ts），不经注册页。

const YEARLY = encodeURI('/ja/年間運勢')
const LIFE_PATH = '/life-path-number'
const PHONE = { width: 390, height: 844 }
/** 键盘弹出后手机上剩下的可视高度 */
const KEYBOARD = { width: 390, height: 500 }

test.use({ viewport: PHONE, hasTouch: true })

const card = (page: Page) => page.getByTestId('reading-unlock')
const unlockButton = (page: Page) => page.getByTestId('reading-unlock-button')
const origin = (baseURL: string | undefined) => new URL(baseURL ?? 'http://localhost:3000').origin

/** 元素整个落在视口里（按键盘弹出后的可视高度） */
async function expectInside(page: Page, target: Locator, label: string) {
  await expect
    .poll(
      async () => {
        const box = await target.boundingBox()
        const height = page.viewportSize()?.height ?? 0
        return box !== null && box.y >= 0 && box.y + box.height <= height
      },
      { message: `${label}应完整落在视口内` },
    )
    .toBe(true)
}

/** 填好日语年度页的出生信息并等结果 */
async function yearlyResult(page: Page) {
  await page.goto(YEARLY)
  await hydrated(page)
  const form = page.locator('main form')
  await expect(form.locator('button[type="submit"]')).toBeEnabled()
  await form.locator('input[name="year"]').fill('1994')
  await form.locator('input[name="month"]').fill('11')
  await form.locator('input[name="day"]').fill('8')
  await fillTimeByName(page, 'time', '07:20')
  await form.locator('button[type="submit"]').click()
  await expect(unlockButton(page)).toBeEnabled({ timeout: 20_000 })
}

/** 压住页面脚本，停在「HTML 已显示、还没恢复」的一刻；调用返回的函数放行 */
async function holdRestore(page: Page) {
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() === 'script') await held
    await route.continue()
  })
  return () => release()
}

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

test('从登录页按返回键、页面重新加载：出生信息、结果与解锁按钮的位置都在', async ({ page }) => {
  await stubTurnstile(page)
  await yearlyResult(page)
  await unlockButton(page).click()
  await expect(page).toHaveURL(/\/ja\/login\?redirect=/)
  const release = await holdRestore(page)
  await page.goBack({ waitUntil: 'commit' })
  await expect(page).toHaveURL(/#r=/)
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
