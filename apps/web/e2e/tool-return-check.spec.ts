import { expect, type Page, test } from '@playwright/test'
import { hydrated, message, signOutFromAccountMenu } from './fixtures.ts'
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

/**
 * 从缓存回来后，压住这一页问「当前登录的是谁」的答复，停在还没确认的一刻（最多 3 秒，之后按没确认处理）。
 * 离开前调用；测试工具拦不到缓存页面发出的请求，所以接在页面自己的 fetch 上。放行用 release()。
 */
async function holdAnswer(page: Page) {
  await page.evaluate(() => {
    const { fetch } = window
    const held = new Promise((resolve) => window.addEventListener('e2e-release', resolve))
    window.addEventListener('pagehide', () => {
      window.fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input)
        const id = url.split('/_serverFn/')[1]?.split('?')[0]
        if (id && atob(id.replaceAll('-', '+').replaceAll('_', '/')).includes('getViewerSpaces'))
          await held
        return fetch(input, init)
      }
    })
  })
}
const release = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('e2e-release')))
const other = { name: 'Second Person' }
const accountMenu = (page: Page) => siteHeader(page).locator('details', { hasText: NAME })
const visibility = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => getComputedStyle(element).visibility)

test('另存档案的弹窗开着就离开，回来前换了账号：核对时整页连弹窗和页头都遮着，随后是空白页', async ({
  page,
  context,
  baseURL,
}) => {
  await signedInVisitor(context, origin(baseURL))
  await page.goto('/numerology-calculator')
  await hydrated(page)
  await expect(siteHeader(page)).toContainText(NAME)
  await toolForm(page).locator('input[name="name"]').fill('Ada Zebra')
  await birthday(page)
  await toolForm(page)
    .getByRole('button', { name: message('profiles_save_as') })
    .click()
  await expect(page.getByRole('dialog')).toContainText('1994')
  await holdAnswer(page)
  await awayAndBack(page, async () => void (await signedInVisitor(context, origin(baseURL), other)))
  await expect(same(page)).toHaveCount(1)
  for (const selector of ['[role="dialog"]', '[role="dialog"] input', 'main', 'header'])
    expect(await visibility(page, selector), selector).toBe('hidden')
  await page.keyboard.press('Tab')
  expect(
    await page.evaluate(() => document.activeElement?.closest('[role="dialog"], main')),
  ).toBeNull()
  await release(page)
  await expect(same(page)).toHaveCount(0, SETTLE)
  await hydrated(page)
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
  await expect(toolForm(page).locator('input[name="name"]')).toHaveValue('')
  await expect(siteHeader(page)).toContainText(other.name)
})

test('没填写过的页面，回来前换了账号但没点退出：确认前页头不露出旧名字，确认后是新账号', async ({
  page,
  context,
  baseURL,
}) => {
  await signedInVisitor(context, origin(baseURL))
  await page.goto('/tarot/cards')
  await hydrated(page)
  const menu = accountMenu(page)
  await expect(menu).toHaveCount(1)
  const place = await menu.boundingBox()
  await menu.locator('summary').click()
  await holdAnswer(page)
  await awayAndBack(page, async () => void (await signedInVisitor(context, origin(baseURL), other)))
  await expect(page.locator('main')).toBeVisible()
  await expect(menu).toBeHidden()
  await expect(menu).not.toHaveAttribute('open')
  expect(await menu.boundingBox()).toEqual(place)
  await release(page)
  await expect(siteHeader(page)).toContainText(other.name)
  await expect(siteHeader(page)).not.toContainText(NAME)
  await expect(siteHeader(page).locator('details', { hasText: other.name })).toBeVisible()
  await expect(same(page)).toHaveCount(1)
})

test('第一次核对的正文还没到就又离开，换了账号再回来、这次查询失败：旧答复晚到也不露出旧名字', async ({
  page,
  context,
  baseURL,
}) => {
  await signedInVisitor(context, origin(baseURL))
  await page.goto('/tarot/cards')
  await hydrated(page)
  const menu = accountMenu(page)
  await expect(menu).toBeVisible()
  // 接在页面自己的 fetch 上（见 holdAnswer）：第一次查到的是原账号，正文压到放行才交出；第二次等放行后失败
  await page.evaluate(() => {
    const { fetch } = window
    const { dataset } = document.documentElement
    const event = (name: string) =>
      new Promise((resolve) => window.addEventListener(name, resolve, { once: true }))
    let asked = 0
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      const id = url.split('/_serverFn/')[1]?.split('?')[0]
      if (!id || !atob(id.replaceAll('-', '+').replaceAll('_', '/')).includes('getViewerSpaces'))
        return fetch(input, init)
      if (++asked > 1) {
        const failing = event('e2e-fail')
        dataset.e2eAsked = String(asked)
        await failing
        throw new TypeError('Failed to fetch')
      }
      const release = event('e2e-release')
      const response = await fetch(input, init)
      const body = await response.text()
      dataset.e2eAsked = body.includes('Fixture Visitor') ? '1' : 'wrong account'
      await release
      return new Response(body, response)
    }
  })
  const asked = page.locator('html')
  await awayAndBack(page)
  await expect(asked).toHaveAttribute('data-e2e-asked', '1')
  await expect(menu).toBeHidden()
  await awayAndBack(page, async () => void (await signedInVisitor(context, origin(baseURL), other)))
  await expect(asked).toHaveAttribute('data-e2e-asked', '2')
  await release(page)
  await page.waitForTimeout(300)
  await expect(menu).toBeHidden()
  await page.evaluate(() => window.dispatchEvent(new Event('e2e-fail')))
  await expect(page.locator('html[data-checking-account]')).toHaveCount(0, SETTLE)
  await expect(siteHeader(page)).not.toContainText(NAME)
  await expect(siteHeader(page).locator('a[href*="login"]:visible').first()).toBeVisible()
  await expect(same(page)).toHaveCount(1)
})

for (const [how, leave] of [
  [
    '浏览器后退到前一个工具页',
    async (page: Page) => {
      await page.evaluate(() => history.back())
      await expect.poll(() => pathOf(page), SETTLE).toBe('/life-path-number')
    },
  ],
  [
    '站内换到首页（同一份页面，首页没有表单）',
    async (page: Page) => {
      // 遮着时点不到，由脚本触发
      await page.evaluate(() =>
        document.querySelector<HTMLElement>('header[data-link-zone="nav"] a[href="/"]')?.click(),
      )
      await expect.poll(() => pathOf(page), SETTLE).toBe('/')
    },
  ],
] as const)
  test(`核对还没有答复就${how}：不遮、不重新加载，新填的还在`, async ({
    page,
    context,
    baseURL,
  }) => {
    await signedInVisitor(context, origin(baseURL))
    await page.goto('/life-path-number')
    await hydrated(page)
    await page.goto('/numerology-calculator')
    await hydrated(page)
    await expect(siteHeader(page)).toContainText(NAME)
    await toolForm(page).locator('input[name="name"]').fill('Ada Zebra')
    await holdAnswer(page)
    await awayAndBack(
      page,
      async () => void (await signedInVisitor(context, origin(baseURL), other)),
    )
    expect(await visibility(page, 'main')).toBe('hidden')
    await leave(page)
    await expect(page.locator('main')).toBeVisible(SETTLE)
    await hydrated(page)
    await expect(toolForm(page).locator('input[name="name"]')).toHaveCount(0)
    const form = pathOf(page) !== '/'
    if (form) await birthday(page)
    await page.evaluate(() => {
      document.documentElement.dataset.e2eNew = ''
    })
    await release(page)
    await page.waitForTimeout(4_000)
    await expect(page.locator('html[data-e2e-new]')).toHaveCount(1)
    await expect(page.locator('main')).toBeVisible()
    if (form) await expect(toolForm(page).locator('[data-part="year"]')).toHaveValue('1994')
    // 首页与原来的工具页是同一份页面，离开前做的标记还在，说明中途也没有重新加载过
    else await expect(same(page)).toHaveCount(1)
  })

test('打开别人分享的流年链接，回来前换了账号：重新加载后仍照链接显示', async ({
  page,
  context,
  baseURL,
}) => {
  await signedInVisitor(context, origin(baseURL))
  const shared = Buffer.from(JSON.stringify({ month: 11, day: 8, year: 2026 })).toString(
    'base64url',
  )
  await page.goto(`/personal-year-number#r=${shared}`)
  await hydrated(page)
  const result = page.locator('main [aria-live="polite"] :is(h2, h3, p)').first()
  await expect(result).toBeVisible(SETTLE)
  await expect(siteHeader(page)).toContainText(NAME)
  await awayAndBack(page, async () => void (await signedInVisitor(context, origin(baseURL), other)))
  await expect(same(page)).toHaveCount(0, SETTLE)
  await expect(result).toBeVisible(SETTLE)
  expect(new URL(page.url()).hash).toBe(`#r=${shared}`)
})
