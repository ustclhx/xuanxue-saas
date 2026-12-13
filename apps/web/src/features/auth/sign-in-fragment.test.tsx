// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '../../paraglide/messages.js'
import { baseLocale, overwriteGetLocale } from '../../paraglide/runtime.js'
import { testLocale } from '../i18n/test-locales.ts'
import { encodeShareInput } from '../tools/share.ts'

// 出生信息（工具页的 `#r=` 片段）不随登录带出去：回跳地址、邮件里的地址、Google 登录请求体都不含片段，
// 登录页地址本身带着片段时也一样。个人空间页面的片段（页内位置）照常接回。

const social = vi.hoisted(() => vi.fn(async () => ({ data: null, error: null })))
vi.mock('./auth-client.ts', () => ({ authClient: () => ({ signIn: { social } }) }))
const { OAuthButton } = await import('./oauth-button.tsx')
const { emailCallbackURL, signInCallbackURL, signInErrorCallbackURL } = await import(
  './sign-in-destination.ts'
)

const visit = (url: string) =>
  vi.stubGlobal('location', Object.assign(new URL(url, 'http://localhost'), { assign: vi.fn() }))

beforeEach(() => social.mockClear())
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  overwriteGetLocale(() => baseLocale)
})

const BIRTH = encodeShareInput({ year: '1990', month: '5', day: '15', time: '10:30' })
const DATE = encodeShareInput({ date: '1987-11-29' })

describe.each([
  {
    site: '东方站',
    locale: 'ko',
    login: '/ko/login',
    tool: '/ko/%EB%A7%8C%EC%84%B8%EB%A0%A5',
    r: BIRTH,
  },
  { site: '东方站', locale: 'en', login: '/login', tool: '/bazi-calculator', r: BIRTH },
  { site: '西方站', locale: 'en', login: '/login', tool: '/life-path-number', r: DATE },
  { site: '西方站', locale: 'es', login: '/es/login', tool: '/es/numero-de-vida', r: DATE },
] as const)('$site $locale：从带 #r= 的工具页登录', ({ locale, login, tool, r }) => {
  beforeEach(() => {
    overwriteGetLocale(() => testLocale(locale))
    visit(`${login}?redirect=${encodeURIComponent(tool)}#r=${r}`)
  })

  it('成功、失败与邮件回跳地址都不含片段', () => {
    expect(signInCallbackURL()).toBe(tool)
    expect(emailCallbackURL()).toBe(tool)
    expect(signInErrorCallbackURL()).toBe(`${login}?redirect=${encodeURIComponent(tool)}`)
  })

  it('Google 登录的请求体不含片段', async () => {
    render(<OAuthButton provider="google" />)
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: m.auth_continue_with_google() })),
    )
    expect(social).toHaveBeenCalledTimes(1)
    const body = JSON.stringify(social.mock.calls)
    expect(body).toContain(tool)
    expect(body).not.toContain('#')
    expect(body).not.toContain(r)
  })

  it('redirect 参数里混进片段时整个不采用', () => {
    visit(`${login}?redirect=${encodeURIComponent(`${tool}#r=${r}`)}`)
    for (const url of [signInCallbackURL(), emailCallbackURL()]) expect(url).not.toContain(r)
  })
})

it('回个人空间某一页时，成功与失败的回跳都保留页内位置', () => {
  visit('/login?redirect=%2Fapp%2Fu-1&error=access_denied#notifications')
  expect(signInCallbackURL()).toBe('/app/u-1#notifications')
  expect(signInErrorCallbackURL()).toBe('/login?redirect=%2Fapp%2Fu-1#notifications')
})
