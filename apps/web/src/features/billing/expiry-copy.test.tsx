import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { m } from '../../paraglide/messages.js'
import { baseLocale, locales, overwriteGetLocale } from '../../paraglide/runtime.js'
import { PackOption } from './billing-sections.tsx'
import { batchExpiry, billingPackExpiry } from './expiry-copy.ts'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}))
afterEach(() => overwriteGetLocale(() => baseLocale))

// 积分包有效期由套餐 creditExpiryDays 决定：有期限的积分包不出现「不过期」，只有无期限才说「不过期」。
const PERMANENCE =
  /never expire|don't expire|doesn't expire|do not expire|does not expire|永不过期|不会过期|长期有效|永久有效|不过期/i

const text = (html: string) => html.replace(/<[^>]+>/g, ' ')

describe.each(locales)('其他页面的有效期取文案（%s）', (locale) => {
  it('账单页、用量页只在有效期为空时说「不过期」', () => {
    overwriteGetLocale(() => locale)
    expect(billingPackExpiry(30)).toBe(m.billing_page_pack_expiry({ count: 30 }))
    expect(billingPackExpiry(30)).not.toMatch(PERMANENCE)
    expect(billingPackExpiry(null)).toBe(m.billing_page_pack_permanent())
    expect(batchExpiry('2030-01-01', () => 'Jan 1, 2030')).toBe('Jan 1, 2030')
    expect(batchExpiry(null, () => 'x')).toBe(m.usage_page_no_expiry())
  })
})

describe.each(locales)('账单页积分包购买行的实际渲染（%s）', (locale) => {
  const row = (creditExpiryDays: number | null) =>
    text(
      renderToStaticMarkup(
        <PackOption
          plan={{ name: 'Pack', credits: 500, creditExpiryDays }}
          price="$10"
          disabled={false}
          onBuy={() => {}}
        />,
      ),
    )

  it('有期限的套餐显示期限、不说「不过期」；无期限才说「不过期」', () => {
    overwriteGetLocale(() => locale)
    for (const days of [1, 30, 365]) {
      expect(row(days)).toContain(m.billing_page_pack_expiry({ count: days }))
      expect(row(days)).not.toMatch(PERMANENCE)
    }
    expect(row(null)).toContain(m.billing_page_pack_permanent())
  })
})
