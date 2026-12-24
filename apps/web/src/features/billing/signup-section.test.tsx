// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '../../paraglide/messages.js'
import { SignupBonusSection } from './signup-section.tsx'

const api = vi.hoisted(() => ({ claimSignupBonus: vi.fn() }))
const router = vi.hoisted(() => ({ invalidate: vi.fn() }))
vi.mock('./signup.functions.ts', () => api)
vi.mock('../auth/auth-client.ts', () => ({ accountAuthClient: vi.fn() }))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useRouter: () => router,
}))

beforeEach(() => {
  api.claimSignupBonus.mockReset()
  router.invalidate.mockReset()
})
afterEach(cleanup)

async function clickClaim() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: m.billing_signup_claim() }))
  })
}

describe('SignupBonusSection 赠送还在发', () => {
  it('显示等待、不显示领取按钮，重新读取；次数用完后恢复领取按钮', async () => {
    vi.useFakeTimers()
    try {
      router.invalidate.mockResolvedValue(undefined)
      render(
        <SignupBonusSection userId="user-a" email="a@example.com" verified credits={15} pending />,
      )
      expect(screen.getByRole('status').textContent).toBe(m.billing_credits_arriving())
      expect(screen.queryByRole('button')).toBeNull()
      await act(() => vi.advanceTimersByTimeAsync(30_000))
      expect(router.invalidate).toHaveBeenCalledTimes(15)
      expect(screen.getByRole('button', { name: m.billing_signup_claim() })).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('SignupBonusSection 手动领取', () => {
  it('领到后立即显示已到账、去掉领取按钮，并刷新账户数据', async () => {
    api.claimSignupBonus.mockResolvedValue({ status: 'granted', credits: 15 })
    render(<SignupBonusSection userId="user-a" email="a@example.com" verified credits={15} />)
    await clickClaim()
    expect(screen.getByRole('status').textContent).toBe(m.billing_signup_granted({ credits: 15 }))
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByText(m.billing_signup_verified_notice())).toBeNull()
    expect(router.invalidate).toHaveBeenCalledOnce()
  })

  it.each([
    ['already_claimed', () => m.billing_signup_already_claimed()],
    ['blacklisted', () => m.billing_signup_blacklisted()],
  ] as const)('领取时查明拿不到（%s）：显示原因、去掉领取按钮', async (status, text) => {
    api.claimSignupBonus.mockResolvedValue({ status })
    render(<SignupBonusSection userId="user-a" email="a@example.com" verified credits={15} />)
    await clickClaim()
    expect(screen.getByRole('status').textContent).toBe(text())
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('出错时保留领取按钮，可以重试', async () => {
    api.claimSignupBonus.mockRejectedValue(new Error('network'))
    render(<SignupBonusSection userId="user-a" email="a@example.com" verified credits={15} />)
    await clickClaim()
    expect(screen.getByRole('status').textContent).toBe(m.billing_signup_error())
    expect(screen.getByRole('button', { name: m.billing_signup_claim() })).toBeTruthy()
    expect(router.invalidate).not.toHaveBeenCalled()
  })
})
