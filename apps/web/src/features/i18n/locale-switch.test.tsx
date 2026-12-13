// @vitest-environment happy-dom

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '../../paraglide/messages.js'
import { usePageAccount } from '../auth/page-account.ts'
import { useLocaleSwitch } from './locale-switch.ts'
import { testLocale } from './test-locales.ts'

// 后台与侧边栏布局的语言下拉（language-select.tsx）写账号语言：带上本页登记的账号，
// 服务端拒绝（换号、会话失效、封禁）时提示，本设备的语言记录与页面都不变。

const api = vi.hoisted(() => ({ saveLanguagePreference: vi.fn() }))
vi.mock('./preference.functions.ts', () => api)
const preference = vi.hoisted(() => ({ rememberLocale: vi.fn() }))
vi.mock('./preference.ts', () => preference)

const assign = vi.fn()
beforeEach(() => {
  api.saveLanguagePreference.mockReset()
  preference.rememberLocale.mockReset()
  assign.mockReset()
  vi.spyOn(window, 'location', 'get').mockReturnValue({
    ...window.location,
    href: 'http://localhost/account',
    pathname: '/account',
    assign,
  } as Location)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

let select: ReturnType<typeof useLocaleSwitch>['select']
function Switch() {
  const state = useLocaleSwitch()
  select = state.select
  return state.error ? <p role="alert">{state.error}</p> : null
}
function AccountPage() {
  usePageAccount('user-a')
  return <Switch />
}

describe('保存账号语言', () => {
  it('带上本页登记的账号；成功后才记住语言并刷新', async () => {
    api.saveLanguagePreference.mockResolvedValue({ ok: true })
    render(<AccountPage />)
    await act(() => select(testLocale('ko')))
    expect(api.saveLanguagePreference).toHaveBeenCalledWith({
      data: { locale: 'ko', accountUserId: 'user-a' },
    })
    expect(preference.rememberLocale).toHaveBeenCalledWith('ko')
    expect(assign).toHaveBeenCalledWith('http://localhost/account')
  })

  it('没有登记账号的页面不带账号标记', async () => {
    api.saveLanguagePreference.mockResolvedValue({ ok: true })
    render(<Switch />)
    await act(() => select(testLocale('ko')))
    expect(api.saveLanguagePreference).toHaveBeenCalledWith({ data: { locale: 'ko' } })
  })

  it.each([
    ['ACCOUNT_SWITCHED', () => m.account_errors_account_switched()],
    ['SESSION_REQUIRED', () => m.account_errors_session_required()],
    ['USER_BANNED', () => m.account_errors_user_banned()],
  ] as const)('%s：显示原因，语言记录与页面都不变', async (code, text) => {
    api.saveLanguagePreference.mockResolvedValue({ ok: false, code })
    render(<AccountPage />)
    await act(() => select(testLocale('ko')))
    expect(screen.getByRole('alert').textContent).toBe(text())
    expect(preference.rememberLocale).not.toHaveBeenCalled()
    expect(assign).not.toHaveBeenCalled()
  })
})
