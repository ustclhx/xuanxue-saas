import { expect, type Page, test } from '@playwright/test'
import { hydrated, signOutFromAccountMenu } from './fixtures.ts'
import { chooseOption } from './select.ts'
import { signedInVisitor } from './session-fixture.ts'
import { origin, toolForm } from './unlock-return-steps.ts'

// 退出或换账号后按返回键，工具页不再显示上一个人的内容（openspec tool-pages「退出或换账号后按返回键」）。
// 要真实的前进后退缓存，浏览器设置与 unlock-return-bfcache.spec.ts 相同；由 playwright.unlock-return.config.ts 每周运行。
test.use({
  channel: 'chromium',
  reducedMotion: 'reduce',
  launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] },
})
test.setTimeout(180_000)

const NAME = 'Fixture Visitor'
const SETTLE = { timeout: 20_000 }
const pathOf = (page: Page) => new URL(page.url()).pathname

async function birthday(page: Page) {
  const form = toolForm(page)
  await form.locator('[data-part="year"]').fill('1994')
  await form.locator('[data-part="month"]').fill('11')
  await form.locator('[data-part="day"]').fill('8')
}
const calculate = (page: Page) => toolForm(page).locator('button[type="submit"]').click()

/** 每种填写方式一页：[页面, 填写并出结果, 只有填过才有的内容] */
const TOOLS = [
  {
    path: '/numerology-calculator',
    fill: async (page: Page) => {
      await toolForm(page).locator('input[name="name"]').fill('Ada Zebra')
      await birthday(page)
      await calculate(page)
    },
    own: (page: Page) => page.locator('#life-path'),
  },
  {
    path: '/tarot/love',
    fill: async (page: Page) => {
      await toolForm(page).getByRole('textbox').first().fill('Will Zebra win?')
      await calculate(page)
      await page.getByTestId('tarot-cut-spread').locator('button').nth(30).click()
      const slots = page.locator('[data-slot-index]')
      for (let i = 0; i < (await slots.count()); i++) await slots.nth(i).click()
      // 结果写进地址之后再离开
      await expect(page).toHaveURL(/#r=/)
    },
    own: (page: Page) => page.getByTestId('tarot-result-card').first(),
  },
  {
    // 数字页的小表单带着生日去计算器，那一页没有直接填写过
    path: '/personal-year-number/3',
    lands: '/personal-year-number',
    fill: async (page: Page) => {
      await chooseOption(toolForm(page).getByRole('combobox').first(), { value: '11' })
      await toolForm(page).locator('input[name="day"]').fill('8')
      await calculate(page)
      await expect(page).toHaveURL(/#r=/)
      await hydrated(page)
    },
    own: (page: Page) => page.locator('main [aria-live="polite"] :is(h2, h3, p)').first(),
  },
]

/** 去另一个文档再后退。由浏览器缓存原样拿回时 `data-e2e-same` 还在，重新加载后就没了 */
async function awayAndBack(page: Page, meanwhile = async () => {}) {
  const from = pathOf(page)
  await page.evaluate(() => {
    document.documentElement.dataset.e2eSame = ''
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) sessionStorage.setItem('e2e.cached', '1')
    })
    sessionStorage.removeItem('e2e.cached')
    window.location.href = '/privacy'
  })
  await expect.poll(() => pathOf(page), SETTLE).toBe('/privacy')
  await meanwhile()
  await expect(async () => {
    await page.evaluate(() => history.back())
    await page.waitForTimeout(700)
    expect(pathOf(page)).toBe(from)
  }).toPass(SETTLE)
  // 确实是从缓存拿回来的，不是没进缓存
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('e2e.cached')).catch(() => null), SETTLE)
    .toBe('1')
}
const siteHeader = (page: Page) => page.locator('header[data-link-zone="nav"]')
const same = (page: Page) => page.locator('html[data-e2e-same]')

for (const { path, lands = path, fill, own } of TOOLS)
  test(`${path}：没退出时按返回键照旧；同标签页退出、另一标签页退出、换账号后都是空白`, async ({
    page,
    context,
    baseURL,
  }) => {
    const signIn = () => signedInVisitor(context, origin(baseURL))
    const filled = async () => {
      await page.goto(path)
      await hydrated(page)
      await expect(siteHeader(page)).toContainText(NAME)
      await fill(page)
      await expect(own(page)).toBeVisible(SETTLE)
      expect(pathOf(page)).toBe(lands)
    }
    const blank = async () => {
      await expect(same(page)).toHaveCount(0, SETTLE)
      await hydrated(page)
      await expect(page.locator('main')).toBeVisible()
      await page.waitForTimeout(1_000)
      await expect(own(page)).toHaveCount(0)
      await expect(page.locator('main')).not.toContainText('Zebra')
      const values = await toolForm(page)
        .locator('input:not([type="checkbox"])')
        .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))
      expect(values.join(' ')).not.toMatch(/zebra|1994/i)
    }
    await signIn()
    await filled()
    await awayAndBack(page)
    await expect(own(page)).toBeVisible(SETTLE)
    await expect(same(page)).toHaveCount(1)

    await awayAndBack(page, () => signOutFromAccountMenu(page, NAME))
    await blank()
    await expect(siteHeader(page)).not.toContainText(NAME)

    await signIn()
    await filled()
    await awayAndBack(page, async () => {
      const other = await context.newPage()
      await other.goto('/privacy')
      await signOutFromAccountMenu(other, NAME)
      await other.close()
      await page.bringToFront()
    })
    await blank()

    await signIn()
    await filled()
    await awayAndBack(page, async () => void (await signIn()))
    await blank()
  })

test('访客填写后按返回键照旧；没填写过的页面不遮，页头不再显示已退出的账号', async ({
  page,
  context,
  baseURL,
}) => {
  const [tool] = TOOLS
  if (!tool) throw new Error('缺少用例页面')
  await page.goto(tool.path)
  await hydrated(page)
  await tool.fill(page)
  await expect(tool.own(page)).toBeVisible(SETTLE)
  await awayAndBack(page)
  await expect(tool.own(page)).toBeVisible(SETTLE)
  await expect(same(page)).toHaveCount(1)

  await signedInVisitor(context, origin(baseURL))
  await page.goto('/tarot/cards')
  await hydrated(page)
  await expect(siteHeader(page)).toContainText(NAME)
  await awayAndBack(page, () => signOutFromAccountMenu(page, NAME))
  await expect(page.locator('main')).toBeVisible()
  await expect(siteHeader(page)).not.toContainText(NAME)
  await expect(same(page)).toHaveCount(1)
})
