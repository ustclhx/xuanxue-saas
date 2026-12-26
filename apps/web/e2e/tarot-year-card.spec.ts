import { expect, test } from '@playwright/test'
import { PERSONAL_YEAR_COPY } from '../src/features/west-content/personal-year/copy.ts'
import { TAROT_YEAR_COPY } from '../src/features/west-content/tarot-year/copy.ts'
import { TAROT_YEAR_PATHS } from '../src/features/west-content/tarot-year/paths.ts'

const copy = TAROT_YEAR_COPY.en
const { months } = PERSONAL_YEAR_COPY.en

// 塔罗年度牌计算器：报错只标错的那一项；改生日连续计算；Destiny Matrix 与个人牌之间来回切换，网址不变。
test('年度牌：报错、连续计算两次、切换到另一种算法的牌再返回', async ({ page }) => {
  // 新版 Chromium 的 scrollIntoView 返回 Promise：固定成这一行为，测试用的浏览器版本不同也能测到
  await page.addInitScript(() => {
    const scroll = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (options) {
      scroll.call(this, options)
      return Promise.resolve() as unknown as undefined
    }
  })
  await page.goto(TAROT_YEAR_PATHS.en)
  const form = page.locator('main form')
  const month = form.getByRole('combobox').first()
  const day = form.locator('input[name="day"]')
  const submit = form.getByRole('button', { name: copy.calculate })
  const shown = page.locator('[data-year-card]:visible')
  const choose = async (index: number) => {
    await month.click()
    await page.getByRole('option', { name: months[index - 1] ?? '', exact: true }).click()
    await expect(page.getByRole('listbox')).toHaveCount(0)
  }

  await expect(submit).toBeEnabled()
  await expect(page.locator('[data-year-card]')).toHaveCount(22)

  await day.fill('15')
  await submit.click()
  await expect(form.getByRole('alert')).toHaveText(copy.dateError)
  await expect(month).toHaveAttribute('aria-invalid', 'true')
  await expect(day).not.toHaveAttribute('aria-invalid')
  await expect(month).toBeFocused()

  await choose(2)
  await day.fill('31')
  await submit.click()
  await expect(day).toHaveAttribute('aria-invalid', 'true')
  await expect(month).not.toHaveAttribute('aria-invalid')
  await expect(day).toBeFocused()

  // 默认年份随构建日期变，算例固定用 2027 年
  await form.getByRole('combobox').nth(1).click()
  await page.getByRole('option', { name: '2027', exact: true }).click()
  await expect(page.getByRole('listbox')).toHaveCount(0)
  await choose(1)
  await day.fill('3')
  await submit.click()
  await expect(form.getByRole('alert')).toHaveCount(0)
  await expect(page.getByText(copy.resultLine(2027, 6), { exact: true })).toBeVisible()

  await choose(7)
  await day.fill('15')
  await submit.click()
  await expect(page.getByText(copy.resultLine(2027, 15), { exact: true })).toBeVisible()
  await expect(shown).toHaveAttribute('data-year-card', '15')

  await page.getByRole('button', { name: /^Destiny Matrix · 6 / }).click()
  await expect(shown).toHaveAttribute('data-year-card', '6')
  await expect(page.getByRole('heading', { name: copy.cardsTitle })).toBeFocused()
  await page.getByRole('button', { name: copy.backToMine }).click()
  await expect(shown).toHaveAttribute('data-year-card', '15')
  expect(new URL(page.url()).pathname).toBe(TAROT_YEAR_PATHS.en)
  expect(new URL(page.url()).hash).toBe('')
})
