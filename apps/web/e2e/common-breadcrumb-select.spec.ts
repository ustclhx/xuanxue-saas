/// <reference lib="dom" />
import { expect, type Locator, type Page, test } from '@playwright/test'
import { chooseOption } from './select.ts'
import { expectNoTouchHitOverlap } from './touch-hit.ts'

// 公共组件两处（事项 419 设计师验收）：面包屑链接的触屏可点高度、下拉打开时选中行不落在渐隐里。
// 两者都依赖真实布局与命中测试，jsdom 量不出来。

const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }

/** 从链接上下各 30px 逐像素做命中测试，返回点下去落在该链接上的高度 */
const hitHeight = (link: Locator) =>
  link.evaluate((el) => {
    const r = el.getBoundingClientRect()
    let height = 0
    for (let y = r.top - 30 + 0.5; y < r.bottom + 30; y++)
      if (document.elementFromPoint(r.left + 4, y)?.closest('a') === el) height++
    return height
  })

test.describe('面包屑触屏点击区域', () => {
  test.use(phone)

  // 工具页自带的一套（两级上级），东西两站各看一页
  for (const [site, path] of [
    ['west', '/life-path-number/7'],
    ['west', '/es/numero-de-vida/3'],
    ['east', '/zh-hant/日主查詢'],
  ] as const)
    test(`${site} ${path}`, async ({ page, baseURL }) => {
      const origin = new URL(baseURL ?? 'http://localhost:3000')
      if (site === 'east') origin.hostname = 'east.localhost'
      await page.goto(new URL(path, origin).href)
      const links = page.locator('nav[data-link-zone="nav"] ol a')
      await expect(links).toHaveCount(2)
      for (const link of await links.all()) expect(await hitHeight(link)).toBeGreaterThanOrEqual(44)
      await expectNoTouchHitOverlap(page, { scope: 'nav[data-link-zone="nav"]', minTargets: 2 })
      const lastBottom = await links.last().evaluate((el) => el.getBoundingClientRect().bottom + 8)
      const heading = await page.getByRole('heading', { level: 1 }).boundingBox()
      expect(heading?.y).toBeGreaterThanOrEqual(lastBottom)
    })
})

// 两个链接折成两行时，下一行向上的扩展区会伸到上一行：文字上的点按必须仍进自己的链接
test.describe('面包屑折行', () => {
  test.use({ ...phone, viewport: { width: 280, height: 844 } })

  test('每个链接文字上的点都命中自己', async ({ page }) => {
    await page.goto('/es/tarot/cartas/the-lovers')
    const links = page.locator('nav[data-link-zone="nav"] ol a')
    await expect(links).toHaveCount(2)
    const [first, second] = await Promise.all([
      links.first().boundingBox(),
      links.last().boundingBox(),
    ])
    if (!first || !second) throw new Error('breadcrumb links have no box')
    expect(second.y).toBeGreaterThanOrEqual(first.y + first.height)
    for (const link of await links.all()) {
      const misses = await link.evaluate((el) => {
        const found: string[] = []
        // 链接可能自身折成多行，逐行取文字框
        for (const r of el.getClientRects())
          for (let x = r.left + 1; x < r.right - 1; x += 4)
            for (let y = r.top + 1; y < r.bottom - 1; y += 2)
              if (document.elementFromPoint(x, y)?.closest('a') !== el) found.push(`${x},${y}`)
        return found
      })
      expect(misses).toEqual([])
    }
    // 审查时点错去向的位置：首个链接文字靠下处
    await expect
      .poll(async () => {
        if (!new URL(page.url()).pathname.endsWith('/es'))
          await page.touchscreen.tap(first.x + 21, first.y + first.height - 4)
        return new URL(page.url()).pathname
      })
      .toBe('/es')
  })
})

/** 行与滚动视口的关系：离视口上下沿的距离，以及那一侧是否还能滚（能滚的一侧才有渐隐） */
const clearance = (row: Locator) =>
  row.evaluate((el) => {
    const view = el.closest('[data-slot="scroll-area-viewport"]') as HTMLElement
    const r = el.getBoundingClientRect()
    const v = view.getBoundingClientRect()
    const fade = Number.parseFloat(getComputedStyle(view).getPropertyValue('--scroll-fade-size'))
    const need = (more: boolean) => (more ? fade : 0)
    return {
      top: r.top - v.top - need(view.scrollTop > 1),
      bottom:
        v.bottom - r.bottom - need(view.scrollTop + view.clientHeight < view.scrollHeight - 1),
    }
  })

async function expectClear(row: Locator) {
  // 弹层带缩放入场动画，等它停稳；0.5px 以内是亚像素取整
  await expect
    .poll(async () => {
      const value = await row.getAttribute('data-value')
      const { top, bottom } = await clearance(row)
      return Math.min(top, bottom) >= -0.5 ? 'clear' : `${value}: top ${top}, bottom ${bottom}`
    })
    .toBe('clear')
}

async function checkPicker(page: Page) {
  await page.goto('/es/calculadora-arcano-del-ano')
  // 查牌区的下拉：22 项，远超弹层高度
  const trigger = page.getByRole('combobox').last()
  const selected = page.locator('[role="option"][data-state="checked"]')
  // 首项、中段、末项
  for (const value of ['1', '15', '22', '7']) {
    await chooseOption(trigger, { value })
    await trigger.click()
    await expect(selected).toHaveAttribute('data-value', value)
    await expect(selected).toBeFocused()
    await expectClear(selected)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('listbox')).toHaveCount(0)
  }
  // 键盘逐行从首项走到末项再走回来：焦点行始终在渐隐之外
  await chooseOption(trigger, { value: '1' })
  // 指针停在弹层上时，列表一滚基元就把焦点交给指针下的行
  await page.mouse.move(0, 0)
  await trigger.press('Enter')
  const focused = page.locator('[role="option"]:focus')
  await expect(focused).toHaveAttribute('data-value', '1')
  // 基元用定时器移焦：每一步等焦点到了下一项再量
  const steps = [
    ...Array.from({ length: 21 }, (_, i) => ['ArrowDown', i + 2] as const),
    ...Array.from({ length: 21 }, (_, i) => ['ArrowUp', 21 - i] as const),
  ]
  for (const [key, value] of steps) {
    await page.keyboard.press(key)
    await expect(focused).toHaveAttribute('data-value', String(value))
    await expectClear(focused)
  }
}

test.describe('下拉选中行不被渐隐盖住', () => {
  // 要逐行走完 22 项
  test.describe.configure({ timeout: 90_000 })

  test('桌面', async ({ page }) => {
    await checkPicker(page)
  })

  test.describe('触屏', () => {
    test.use(phone)
    test('390', async ({ page }) => {
      await checkPicker(page)
    })
  })
})
