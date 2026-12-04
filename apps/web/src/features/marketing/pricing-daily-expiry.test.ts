import { readFileSync } from 'node:fs'
import { templateSettings } from '@xuanxue/db'
import { describe, expect, it } from 'vitest'

// 定价页是预渲染的，读不到运行时设置，「每日积分 N 天有效」只能写在文案里。
// 这里守住文案里的天数等于后台设置 credits.dailyExpiryDays 的默认值（生产在用默认值）。
const LOCALES = ['en', 'es', 'ko', 'ja', 'zh-Hans', 'zh-Hant'] as const
const messages = (locale: string) =>
  JSON.parse(
    readFileSync(new URL(`../../../messages/${locale}/marketing.json`, import.meta.url), 'utf8'),
  ) as Record<string, string>

describe('定价页每日积分有效期文案', () => {
  const days = templateSettings['credits.dailyExpiryDays'].default
  it.each(LOCALES)('%s 的 pricing_free_daily_expiry 天数等于设置默认值', (locale) => {
    const text = messages(locale).pricing_free_daily_expiry ?? ''
    const numbers = text.match(/\d+/g)?.map(Number) ?? []
    expect(
      numbers,
      `messages/${locale}/marketing.json 的 pricing_free_daily_expiry 写的是 ${numbers.join('、') || '（没有数字）'} 天，` +
        `但 packages/db/src/settings.ts 里 credits.dailyExpiryDays 的默认值是 ${days}。` +
        '改了默认值就同步改六种语言的这句文案；只在后台改了生产值时，也要同步改文案。',
    ).toEqual([days])
  })
})
