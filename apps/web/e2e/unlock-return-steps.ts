import { expect, type Locator, type Page } from '@playwright/test'
import { fillDate, fillTimeByName } from './date-field.ts'
import { hydrated, message } from './fixtures.ts'

// 事项 391：手机访客「点解锁 → 登录 / 注册 → 回来」的公用步骤（unlock-return.spec.ts 进合并前冒烟，
// unlock-return-full.spec.ts 由夜间检查运行）。详批模型与积分包由 smoke-setup.ts 准备。

export const YEARLY = encodeURI('/ja/年間運勢')
export const LIFE_PATH = '/life-path-number'
const CALCULATOR = '/numerology-calculator'
export const PHONE = { width: 390, height: 844 }
/** 键盘弹出后手机上剩下的可视高度 */
export const KEYBOARD = { width: 390, height: 500 }

export const card = (page: Page) => page.getByTestId('reading-unlock')
/** 工具表单；结果出来后页面上还有订阅表单 */
export const toolForm = (page: Page) => page.locator('main form').first()
export const unlockButton = (page: Page) => page.getByTestId('reading-unlock-button')
export const origin = (baseURL: string | undefined) =>
  new URL(baseURL ?? 'http://localhost:3000').origin

/** 元素整个落在视口里（按键盘弹出后的可视高度） */
export async function expectInside(page: Page, target: Locator, label: string) {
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
export async function yearlyResult(page: Page) {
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
export async function holdRestore(page: Page) {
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

/** 完整计算器：填好姓名与出生日期并等结果（解锁卡随结果出现） */
export async function numerologyResult(page: Page, name: string, date: string) {
  await page.goto(CALCULATOR)
  await hydrated(page)
  const submit = toolForm(page).locator('button[type="submit"]')
  await expect(submit).toBeEnabled()
  await toolForm(page).locator('input[name="name"]').fill(name)
  await fillDate(page, message('numerology_date_label'), date)
  await submit.click()
  await expect(unlockButton(page)).toBeEnabled({ timeout: 20_000 })
}

const PAYMENT_TITLE = 'fixture payment page'
/** 本地付款替身会立刻跳回成功地址；换成一张停得住的假付款页，用例可以在上面按返回键 */
export const paymentPage = (page: Page) =>
  page.route('**/billing-return?**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><title>${PAYMENT_TITLE}</title>`,
    }),
  )

/** 选第一个积分包并等到付款页，返回付款替身的单号（同一个结账标识得到同一个单号） */
export async function choosePack(page: Page) {
  const pack = page.getByTestId('reading-pack').first()
  if (!(await pack.isVisible())) await unlockButton(page).click()
  const paying = page.waitForResponse((response) => response.url().includes('/billing-return?'))
  await pack.click()
  const response = await paying
  if (response.status() === 200) await expect(page).toHaveTitle(PAYMENT_TITLE)
  return new URL(response.url()).searchParams.get('token')
}
