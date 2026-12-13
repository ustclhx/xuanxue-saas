// @vitest-environment happy-dom

import { redirect } from '@tanstack/react-router'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '../../paraglide/messages.js'
import { baseLocale, type Locale, overwriteGetLocale } from '../../paraglide/runtime.js'
import { MessageFeedback } from '../ai/chat-extras.tsx'
import type { AppLocale } from '../i18n/locales.ts'
import { otherLocale, testLocale } from '../i18n/test-locales.ts'
import { NotificationBell } from '../notifications/bell.tsx'
import { NotificationCenter } from '../notifications/center.tsx'
import {
  type NotificationPage,
  NotificationsContext,
  type NotificationsState,
} from '../notifications/store.tsx'
import { sessionEndMessage } from './session-end.ts'
import { signInCallbackURL } from './sign-in-destination.ts'

// 个人空间页面上的写入（页头铃铛、通知区、对话回复评分）：会话失效转到本页语言的登录页，登录后回到同一页同一节；
// 封禁留在本页提示；服务器错误仍提示重试。两站各取两种语言，提示不随另一标签页改掉的语言变。

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
  useRouter: () => ({ navigate: vi.fn() }),
  useLocation: () => 'notifications',
}))
vi.mock('../notifications/notifications.functions.ts', () => ({
  getNotifications: vi.fn(),
  readNotifications: vi.fn(),
}))
Element.prototype.scrollIntoView = vi.fn()
// happy-dom 的 Web Animations 在取消时让 finished 拒绝（未处理）；去掉 animate，motion 改用脚本动画
Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true })

const PAGE: NotificationPage = {
  rows: [
    {
      id: '01890000-0000-7000-8000-000000000001',
      userId: 'u',
      workspaceId: 'w',
      type: 'test',
      title: 'Report ready',
      body: null,
      link: null,
      readAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ],
  unread: 1,
  hasMore: false,
}

const assign = vi.fn()
const visit = (url: string) =>
  vi.stubGlobal('location', Object.assign(new URL(url, 'http://localhost'), { assign }))

beforeEach(() => {
  assign.mockReset()
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  overwriteGetLocale(() => baseLocale)
})

const withNotifications = (children: React.ReactNode, error: unknown) => {
  const state: NotificationsState = {
    slug: 'u-1',
    status: 'ready',
    page: PAGE,
    refresh: vi.fn(async () => {}),
    markRead: vi.fn().mockRejectedValue(error),
    revealCenter: vi.fn(),
    revealRequest: 0,
    acknowledgeReveal: () => false,
  }
  render(<NotificationsContext.Provider value={state}>{children}</NotificationsContext.Provider>)
}

const WRITES = [
  {
    write: '铃铛：全部标为已读',
    show: async (error: unknown, locale: Locale) => {
      withNotifications(<NotificationBell />, error)
      await act(async () => fireEvent.click(screen.getByTestId('notification-bell')))
      return screen.getByRole('button', { name: m.notifications_mark_all_read({}, { locale }) })
    },
    retry: m.notifications_action_failed,
  },
  {
    write: '铃铛：单条标为已读',
    show: async (error: unknown, locale: Locale) => {
      withNotifications(<NotificationBell />, error)
      await act(async () => fireEvent.click(screen.getByTestId('notification-bell')))
      return screen.getByRole('button', {
        name: m.notifications_mark_read({ title: 'Report ready' }, { locale }),
      })
    },
    retry: m.notifications_action_failed,
  },
  {
    write: '通知区：全部标为已读',
    show: async (error: unknown, locale: Locale) => {
      withNotifications(<NotificationCenter />, error)
      return screen.getByRole('button', { name: m.notifications_mark_all_read({}, { locale }) })
    },
    retry: m.notifications_action_failed,
  },
  {
    write: '对话回复评分',
    show: async (error: unknown, locale: Locale) => {
      render(
        <MessageFeedback messageId="r" value={null} onChange={vi.fn().mockRejectedValue(error)} />,
      )
      return screen.getByRole('button', { name: m.subject_chat_feedback_up({}, { locale }) })
    },
    retry: m.subject_chat_feedback_failed,
  },
] as const

const LANGUAGES: readonly (readonly [string, AppLocale, AppLocale, string])[] = otherLocale
  ? [
      ['西方站', 'en', 'es', '/login'],
      ['西方站', 'es', 'en', '/es/login'],
      ['东方站', 'ko', 'zh-Hant', '/ko/login'],
      ['东方站', 'zh-Hant', 'ja', '/zh-hant/login'],
    ]
  : [['默认语言', baseLocale, baseLocale, '/login']]

describe.each(LANGUAGES)(
  '%s 页面语言 %s（另一标签页换成 %s）',
  (_site, pageTag, otherTag, login) => {
    const page = testLocale(pageTag)
    const other = testLocale(otherTag)
    const submit = async (show: (typeof WRITES)[number]['show'], error: unknown) => {
      visit('/app/u-1?tab=a#notifications')
      overwriteGetLocale(() => page)
      const button = await show(error, page)
      overwriteGetLocale(() => other)
      await act(async () => fireEvent.click(button))
      return screen.getByRole('alert').textContent
    }

    it.each(WRITES)('$write 时会话失效：登录后回到同一页同一节', async ({ show }) => {
      const text = await submit(show, redirect({ href: '/login', reloadDocument: true }))
      expect(text).toBe(m.account_errors_session_required({}, { locale: page }))
      const target = `${login}?redirect=${encodeURIComponent('/app/u-1?tab=a')}#notifications`
      expect(assign).toHaveBeenCalledExactlyOnceWith(target)
      // 登录页用现有的回跳函数接回片段
      visit(target)
      expect(signInCallbackURL()).toBe('/app/u-1?tab=a#notifications')
    })

    it.each(WRITES)('$write 时被封禁：留在本页提示', async ({ show }) => {
      const error = redirect({ href: '/login?error=USER_BANNED', reloadDocument: true })
      expect(await submit(show, error)).toBe(m.account_errors_user_banned({}, { locale: page }))
      expect(assign).not.toHaveBeenCalled()
    })

    it.each(WRITES)('$write 时服务器出错：仍提示重试', async ({ show, retry }) => {
      const text = await submit(show, new Error('down'))
      expect([page, other].map((locale) => retry({}, { locale }))).toContain(text)
      expect(assign).not.toHaveBeenCalled()
    })
  },
)

describe('会话失效时跳不跳登录页，只看离开这一页会不会丢内容', () => {
  const lost = () => redirect({ href: '/login?redirect=%2F' })
  it.each([
    ['/app/u-1/profiles', 'ko', '/ko/login?redirect=%2Fapp%2Fu-1%2Fprofiles'],
    ['/account', 'es', '/es/login?redirect=%2Faccount'],
  ] as const)('%s：内容在账号里，转到登录页', (path, tag, login) => {
    const locale = testLocale(tag)
    visit(path)
    expect(sessionEndMessage(lost(), locale)).toBe(
      m.account_errors_session_required({}, { locale }),
    )
    expect(assign.mock.calls).toEqual([[login]])
  })
  it.each([
    ['/ko/%EB%A7%8C%EC%84%B8%EB%A0%A5#r=eyJ5ZWFyIjoiMTk5MCJ9', 'ko'],
    ['/zh-hans/%E5%85%AB%E5%AD%97%E6%8E%92%E7%9B%98', 'zh-Hans'],
    ['/numerology-calculator#r=eyJkYXRlIjoiMTk4Ny0xMS0yOSJ9', 'en'],
    ['/es/numero-de-vida', 'es'],
  ] as const)('%s：输入与结果只在本页，留下并提示', (path, tag) => {
    const locale = testLocale(tag)
    visit(path)
    expect(sessionEndMessage(lost(), locale)).toBe(
      m.account_errors_session_required({}, { locale }),
    )
    expect(assign).not.toHaveBeenCalled()
  })
})
