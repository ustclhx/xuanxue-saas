import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { build } from 'esbuild'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '../../paraglide/messages.js'
import { baseLocale, overwriteGetLocale } from '../../paraglide/runtime.js'
import { SignupBonusSection } from '../billing/signup-section.tsx'
import { EmailVerificationSection } from '../settings/account-sections.tsx'
import { DailyCreditsNotice, DailyGrantNotice } from './daily-notice.tsx'

vi.mock('../billing/signup.functions.ts', () => ({ claimSignupBonus: vi.fn() }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
  useRouter: vi.fn(),
}))

beforeEach(() => overwriteGetLocale(() => baseLocale))
afterEach(() => overwriteGetLocale(() => baseLocale))

describe('daily credit presentation', () => {
  it('keeps a granted notice through cached rerenders until dismissed', async () => {
    // 在真实浏览器挂载组件，确保领取 effect、sessionStorage 和后续重渲染均被执行。
    const bundle = await build({
      stdin: {
        contents: `
          import { createElement } from 'react'
          import { createRoot } from 'react-dom/client'
          import { baseLocale, overwriteGetLocale } from '../../paraglide/runtime.js'
          import { DailyCreditsNotice } from './daily-notice.tsx'
          overwriteGetLocale(() => baseLocale)
          const root = createRoot(document.getElementById('root'))
          document.addEventListener('render-notice', (event) => {
            root.render(createElement(DailyCreditsNotice, { result: event.detail }))
          })
        `,
        resolveDir: fileURLToPath(new URL('.', import.meta.url)),
      },
      bundle: true,
      write: false,
      platform: 'browser',
      format: 'iife',
      define: { 'process.env.NODE_ENV': '"test"' },
    })
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage()
      await page.route('http://daily-notice.test/', (route) =>
        route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
      )
      await page.goto('http://daily-notice.test/')
      await page.addScriptTag({ content: bundle.outputFiles.map((file) => file.text).join('\n') })
      await page.evaluate(() => {
        document.dispatchEvent(
          new CustomEvent('render-notice', {
            detail: {
              status: 'granted',
              grantId: 'daily-grant',
              credits: 10,
              daysThisMonth: 2,
              maxDaysPerMonth: 10,
              expiresAt: '2026-11-17T08:00:00.000Z',
              day: '2026-11-10',
            },
          }),
        )
      })
      await page.getByRole('status').waitFor()
      expect(await page.getByRole('status').textContent()).toContain(
        m.daily_credits_granted({ credits: 10, daysThisMonth: 2, maxDaysPerMonth: 10 }),
      )
      expect(
        await page.evaluate(() => sessionStorage.getItem('daily-credits-notice:daily-grant')),
      ).toBe('shown')

      await page.evaluate(async () => {
        document.dispatchEvent(new CustomEvent('render-notice', { detail: { status: 'cached' } }))
        // 等待 React 提交和被动 effect，避免只验证更新前的 DOM。
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      })
      expect(await page.getByRole('status').count()).toBe(1)
      await page.getByRole('button', { name: m.daily_credits_dismiss(), exact: true }).click()
      await page.getByRole('status').waitFor({ state: 'detached' })
    } finally {
      await browser.close()
    }
  }, 15_000)

  it('shows the granted amount and monthly progress through the display contract', () => {
    const html = renderToStaticMarkup(
      <DailyGrantNotice
        credits={10}
        daysThisMonth={2}
        maxDaysPerMonth={10}
        expiresAt="2026-11-17T08:00:00.000Z"
        onDismiss={() => {}}
      />,
    )
    expect(html).toContain(
      m.daily_credits_granted({ credits: 10, daysThisMonth: 2, maxDaysPerMonth: 10 }),
    )
    // 到期时间按界面语言格式化，不直接显示 ISO 字符串
    const expiresAt = new Intl.DateTimeFormat(baseLocale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date('2026-11-17T08:00:00.000Z'))
    expect(html).toContain(m.daily_credits_expiry({ expiresAt }))
    expect(html).not.toContain('2026-11-17T08:00')
  })

  it('links unverified users to account verification and renders no success for cached checks', () => {
    expect(
      renderToStaticMarkup(<DailyCreditsNotice result={{ status: 'unverified' }} />),
    ).toContain('href="/account"')
    expect(renderToStaticMarkup(<DailyCreditsNotice result={{ status: 'cached' }} />)).toBe('')
  })

  it('explains already-claimed and monthly-limit results with the cross-site shared limit', () => {
    const note = m.daily_credits_shared_note({ site: 'Arcanumber', otherSite: 'Ganjiday' })
    // 静态渲染会转义撇号，比对前还原
    const render = (status: 'already_claimed' | 'monthly_limit') =>
      renderToStaticMarkup(<DailyCreditsNotice result={{ status }} />).replaceAll('&#x27;', "'")
    const claimed = render('already_claimed')
    expect(claimed).toContain(m.daily_credits_already_claimed())
    expect(claimed).toContain(note)
    const limit = render('monthly_limit')
    expect(limit).toContain(m.daily_credits_monthly_limit())
    expect(limit).toContain(note)
  })

  it("says another account with this email got today's credits, without naming the other site", () => {
    const html = renderToStaticMarkup(
      <DailyCreditsNotice result={{ status: 'claimed_elsewhere' }} />,
    ).replaceAll('&#x27;', "'")
    expect(html).toContain(m.daily_credits_claimed_elsewhere())
    expect(html).not.toContain(m.daily_credits_already_claimed())
    expect(html).not.toMatch(/Arcanumber|Ganjiday/)
    // 账单页余额旁已有同一句，布局不重复；其他页面照常显示
    expect(
      renderToStaticMarkup(
        <DailyCreditsNotice
          result={{ status: 'claimed_elsewhere' }}
          pathname="/app/personal/billing"
        />,
      ),
    ).toBe('')
    expect(
      renderToStaticMarkup(
        <DailyCreditsNotice result={{ status: 'claimed_elsewhere' }} pathname="/app/personal" />,
      ),
    ).not.toBe('')
  })

  it('shows why a new account got no signup credits instead of a claim button', () => {
    const render = (reason: 'already_claimed' | 'blacklisted' | null) =>
      renderToStaticMarkup(
        <SignupBonusSection
          userId="user-a"
          email="a@example.com"
          verified
          credits={15}
          reason={reason}
        />,
      ).replaceAll('&#x27;', "'")
    const used = render('already_claimed')
    expect(used).toContain(m.billing_signup_already_claimed())
    expect(used).not.toContain(m.billing_signup_claim())
    const excluded = render('blacklisted')
    expect(excluded).toContain(m.billing_signup_blacklisted())
    expect(excluded).not.toContain('<button')
    const eligible = render(null)
    expect(eligible).toContain(m.billing_signup_claim())
    expect(eligible).not.toContain(m.billing_signup_already_claimed())
  })

  it('shows received instead of a claim button once this account got its signup credits', () => {
    const html = renderToStaticMarkup(
      <SignupBonusSection userId="user-a" email="a@example.com" verified credits={15} granted />,
    )
    expect(html).toContain(m.billing_signup_received())
    expect(html).not.toContain('<button')
    expect(html).not.toContain(m.billing_signup_verified_notice())
  })

  it('keeps email verification available when signup credits are zero', () => {
    const user = {
      id: 'user',
      name: 'User',
      email: 'user@example.com',
      emailVerified: false,
      image: null,
      locale: null,
      timezone: null,
      twoFactorEnabled: false,
    }
    const html = renderToStaticMarkup(
      <>
        <EmailVerificationSection user={user} callbackError={undefined} />
        <SignupBonusSection userId="u" email={user.email} verified={false} credits={0} />
      </>,
    )
    expect(html).toContain(`>${m.account_verification_send()}</button>`)
    expect(html).not.toContain('Signup credits')
  })
})
