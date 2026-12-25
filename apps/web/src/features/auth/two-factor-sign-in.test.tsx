// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { m } from '../../paraglide/messages.js'
import { TURNSTILE_TOKEN_HEADER } from './turnstile.tsx'
import { TwoFactorSignIn } from './two-factor-sign-in.tsx'

const { verifyTotp, verifyBackupCode, finishSignIn } = vi.hoisted(() => ({
  verifyTotp: vi.fn(),
  verifyBackupCode: vi.fn(),
  finishSignIn: vi.fn(),
}))
vi.mock('./auth-client.ts', () => ({
  authClient: () => ({ twoFactor: { verifyTotp, verifyBackupCode } }),
}))
vi.mock('./sign-in-outcome.ts', () => ({ finishSignIn }))

type Options = Parameters<NonNullable<typeof window.turnstile>['render']>[1]
let widget: Options

beforeEach(async () => {
  for (const verify of [verifyTotp, verifyBackupCode])
    verify.mockReset().mockResolvedValue({ data: { token: 'session' }, error: null })
  finishSignIn.mockReset()
  window.turnstile = {
    render: (_element, options) => {
      widget = options
      return '1'
    },
    reset: vi.fn(),
    remove: vi.fn(),
  }
  await act(async () => {
    render(<TwoFactorSignIn siteKey="site-key" onBack={vi.fn()} />)
  })
})
afterEach(() => {
  cleanup()
  delete window.turnstile
})

it.each([
  ['用验证器', false, verifyTotp],
  ['用备用码登录', true, verifyBackupCode],
])('%s：不等人机验证就能点，通过后自动提交一次', async (_name, backup, verify) => {
  if (backup)
    fireEvent.click(screen.getByRole('button', { name: m.auth_two_factor_use_backup_code() }))
  const label = backup ? m.auth_two_factor_backup_code() : m.auth_two_factor_code()
  fireEvent.input(screen.getByLabelText(label), { target: { value: '123 456' } })
  await act(async () => fireEvent.click(screen.getByRole('button', { name: m.auth_sign_in() })))
  expect(screen.getByRole('button', { name: m.auth_verifying() })).toHaveProperty('disabled', true)
  expect(verify).not.toHaveBeenCalled()
  expect(widget.action).toBe('two-factor')
  await act(async () => widget.callback('first'))
  await act(async () => widget.callback('second'))
  expect(verify).toHaveBeenCalledExactlyOnceWith({
    code: '123456',
    fetchOptions: { headers: { [TURNSTILE_TOKEN_HEADER]: 'first' } },
  })
  expect(finishSignIn).toHaveBeenCalledOnce()
})
