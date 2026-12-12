import { expect, test } from '@playwright/test'
import { DAY_MASTER_PATHS } from '../src/features/tools/bazi/eastern-routes.ts'
import { fillTimeByName } from './date-field.ts'
import { hydrated, message } from './fixtures.ts'

// 日干（日主）查询入口页（geo-chatgpt 补充 12-04 第二条）：访客不登录，提交后先看到日干，再带着同一组出生信息打开完整排盘。
// 样例：1990-02-15 为辛亥日；同日 23:55 已换日，为壬子日（取 2 月避开夏令时；韩语默认真太阳时，23:55 换算后仍过 23 点）
const CANONICALS = {
  ko: 'https://ganjiday.com/ko/%EC%9D%BC%EA%B0%84',
  'zh-Hant': 'https://ganjiday.com/zh-hant/%E6%97%A5%E4%B8%BB%E6%9F%A5%E8%A9%A2',
  ja: 'https://ganjiday.com/ja/%E6%97%A5%E5%B9%B2',
  en: 'https://ganjiday.com/day-master-calculator',
} as const
const EXPECTED_HREFLANG = { ...CANONICALS, 'x-default': CANONICALS.en } as const

const PAGES = [
  { locale: 'ko', prefix: '/ko', tool: '/만세력', source: ['/만세력', '/사주/일주'] },
  {
    locale: 'zh-Hant',
    prefix: '/zh-hant',
    tool: '/八字排盤',
    source: ['/八字排盤', '/八字/十神'],
  },
  { locale: 'ja', prefix: '/ja', tool: '/四柱推命', source: ['/四柱推命'] },
  { locale: 'en', prefix: '', tool: '/bazi-calculator', source: ['/bazi-calculator'] },
] as const

for (const { locale, prefix, tool, source } of PAGES) {
  test(`${locale} 日干查询：不登录查到日干，再打开已算好的完整排盘`, async ({ page, baseURL }) => {
    test.setTimeout(90_000)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const url = new URL(baseURL ?? 'http://localhost:3000')
    url.hostname = 'east.localhost'
    const at = (path: string) => `${url.origin}${prefix}${encodeURI(path)}`
    const path = DAY_MASTER_PATHS[locale]

    // 现有页面上的入口能走到本页
    for (const from of source) {
      await page.goto(at(from))
      await expect(
        page.locator(`main [data-link-zone="action"] a[href="${prefix}${encodeURI(path)}"]`),
        from,
      ).toHaveText(new RegExp(message('day_master_entry_link', locale)))
    }

    expect((await page.goto(at(path)))?.status()).toBe(200)
    await hydrated(page)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      message('day_master_title', locale),
    )
    // 发布状态断言（不依赖 noindex 开关）：若 eastDayMaster 被误改回 true，此处直接失败
    await expect(page.locator('meta[name="robots"][content*="noindex"]')).toHaveCount(0)
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(1)
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', CANONICALS[locale])
    const alternates = await page
      .locator('link[rel="alternate"][hreflang]')
      .evaluateAll((els) =>
        Object.fromEntries(
          els.map((el) => [el.getAttribute('hreflang') ?? '', el.getAttribute('href') ?? '']),
        ),
      )
    expect(alternates).toEqual(EXPECTED_HREFLANG)
    const submit = page.getByRole('button', {
      name: message('day_master_submit', locale),
      exact: true,
    })
    await page.locator('input[name="year"]').fill('1990')
    await page.locator('input[name="month"]').fill('2')
    await page.locator('input[name="day"]').fill('15')
    // 只填生日、时间留空也能查
    await submit.click()
    const result = page.locator('#day-master')
    await expect(result).toContainText(message('day_master_name_xin', locale))
    await expect(result).toContainText(message('day_master_meaning_xin', locale))
    await expect(result).toContainText('辛亥')
    await expect(result).toContainText(message('day_master_full_note_no_time', locale))
    // 结果卡与表单同宽
    const width = async (selector: string) =>
      (await page.locator(selector).first().boundingBox())?.width
    expect(await width('#day-master')).toBe(await width('main form'))

    await fillTimeByName(page, 'time', '23:55')
    await submit.click()
    await expect(result).toContainText(message('day_master_name_ren', locale))
    await expect(result).toContainText('壬子')
    await expect(result).toContainText(message('day_master_full_note', locale))

    await page.getByRole('link', { name: message('day_master_full_cta', locale) }).click()
    await expect.poll(() => decodeURI(new URL(page.url()).pathname)).toBe(`${prefix}${tool}`)
    await expect(page.locator('#pillars')).toContainText('壬')
    expect(errors).toEqual([])
  })
}
