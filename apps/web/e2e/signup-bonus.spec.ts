import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import templateConfig from '../../../template.config.ts'
import {
  APP_URL,
  emailLink,
  fixtureDb,
  login,
  message,
  register,
  simulateClientIp,
} from './fixtures.ts'
import { stubTurnstile } from './turnstile.ts'

test('signup credits require email verification and repeat claims grant only once', async ({
  page,
}) => {
  test.skip(
    templateConfig.auth.requireEmailVerification,
    'This flow begins with an unverified session',
  )
  // 衍生项目可把注册赠送设为 0：此时账户页没有领取入口，用例不适用。
  test.skip(
    templateConfig.billing.signupBonusCredits === 0,
    'billing.signupBonusCredits 为 0，无注册赠送',
  )
  const email = `signup-${randomUUID()}@example.com`
  const sql = fixtureDb()
  try {
    await simulateClientIp(page)
    await stubTurnstile(page)
    await register(page, email)
    const [account] = await sql`select id from "user" where email=${email}`
    if (!account) throw new Error('Missing registered fixture')
    await page.goto('/account')
    await expect(
      page.getByRole('button', {
        name: `Verify email to claim ${templateConfig.billing.signupBonusCredits} credits`,
      }),
    ).toBeVisible()
    expect(
      await sql`select id from credit_grant where workspace_id=${account.id} and source='signup'`,
    ).toHaveLength(0)
    await page
      .getByRole('button', {
        name: `Verify email to claim ${templateConfig.billing.signupBonusCredits} credits`,
      })
      .click()
    await expect(
      page.getByText('Verification email sent. Your credits will be added after verification.'),
    ).toBeVisible()
    await page.goto(await emailLink(email))
    await expect(page).toHaveURL(/\/account\?lang=en$/)
    // 验证时已经发放：账户页显示「已到账」，不再给领取按钮
    await expect(page.getByText('You’ve received your signup credits.')).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Claim signup credits', exact: true }),
    ).toHaveCount(0)
    const grants =
      await sql`select amount from credit_grant where workspace_id=${account.id} and source='signup'`
    expect(grants).toEqual([{ amount: templateConfig.billing.signupBonusCredits }])
    // 2026-11-18「版本 B」：验证时一并领取当天每日积分，新用户首日合计 20（注册 15 + 每日 5），进入 App 区不重复发放
    if (templateConfig.credits.dailyEnabled) {
      await page.goto('/app')
      await expect(page).toHaveURL(APP_URL)
      await expect
        .poll(
          async () =>
            (
              await sql`select coalesce(sum(amount), 0)::int as total from credit_grant
                where workspace_id=${account.id} and source in ('signup', 'daily')`
            )[0]?.total,
        )
        .toBe(20)
    }
  } finally {
    await sql.end()
  }
})

test('manual claim switches the account page to received without a reload', async ({ page }) => {
  test.skip(
    templateConfig.auth.requireEmailVerification,
    'This flow begins with an unverified session',
  )
  test.skip(
    templateConfig.billing.signupBonusCredits === 0,
    'billing.signupBonusCredits 为 0，无注册赠送',
  )
  const email = `signup-manual-${randomUUID()}@example.com`
  const sql = fixtureDb()
  try {
    await simulateClientIp(page)
    await stubTurnstile(page)
    await register(page, email)
    // 邮箱已验证但验证时没有发放（如当时发放失败）：账户页给出手动领取按钮
    await sql`update "user" set email_verified = true where email = ${email}`
    await page.goto('/account')
    const claim = page.getByRole('button', { name: 'Claim signup credits', exact: true })
    await expect(claim).toBeEnabled()
    await claim.click()
    await expect(
      page.getByText(`Added ${templateConfig.billing.signupBonusCredits} credits to your account.`),
    ).toBeVisible()
    await expect(claim).toHaveCount(0)
    const [account] = await sql`select id from "user" where email=${email}`
    if (!account) throw new Error('Missing registered fixture')
    const grants =
      await sql`select amount from credit_grant where workspace_id=${account.id} and source='signup'`
    expect(grants).toEqual([{ amount: templateConfig.billing.signupBonusCredits }])
    // 刷新后仍是已到账
    await page.reload()
    await expect(page.getByText('You’ve received your signup credits.')).toBeVisible()
    await expect(claim).toHaveCount(0)
  } finally {
    await sql.end()
  }
})

test('没领到赠送的新用户重新登录后自动到账，账户页显示已到账', async ({ page, context }) => {
  test.skip(
    templateConfig.auth.requireEmailVerification || templateConfig.billing.signupBonusCredits === 0,
    '需要能用未验证邮箱注册，且注册赠送大于 0',
  )
  const email = `signup-backfill-${randomUUID()}@example.com`
  const sql = fixtureDb()
  try {
    await simulateClientIp(page)
    await stubTurnstile(page)
    await register(page, email)
    const [account] = await sql<{ id: string }[]>`
      update "user" set email_verified = true where email = ${email} returning id`
    if (!account) throw new Error('Registered user missing from isolated database')
    await context.clearCookies()
    await login(page, email)
    await page.goto('/account')
    await expect(page.getByText(message('billing_signup_received'))).toBeVisible()
    await expect(page.getByTestId('signup-credits')).toHaveCount(0)
    expect(
      await sql`select amount from credit_grant where workspace_id=${account.id} and source='signup'`,
    ).toEqual([{ amount: templateConfig.billing.signupBonusCredits }])
  } finally {
    await sql.end()
  }
})
