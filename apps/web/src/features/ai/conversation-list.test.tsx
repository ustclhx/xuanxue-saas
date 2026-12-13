// @vitest-environment happy-dom

import { redirect } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ACCOUNT_SWITCHED } from '@xuanxue/auth/account-user'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '../../paraglide/messages.js'
import { baseLocale, overwriteGetLocale } from '../../paraglide/runtime.js'
import { usePageAccount } from '../auth/page-account.ts'
import { testLocale } from '../i18n/test-locales.ts'
import { ConversationList } from './conversation-list.tsx'
import {
  createConversation,
  renameConversation,
  setConversationArchived,
} from './conversations.functions.ts'

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children, to, ...props }: { children: React.ReactNode; to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
  useRouter: () => ({ invalidate: vi.fn() }),
}))

vi.mock('./conversations.functions.ts', () => ({
  createConversation: vi.fn(),
  renameConversation: vi.fn(),
  setConversationArchived: vi.fn(),
}))

function WithAccount({ userId, children }: { userId: string; children: React.ReactNode }) {
  usePageAccount(userId)
  return <>{children}</>
}

const page = {
  active: [
    {
      id: '01900000-0000-7000-8000-000000000001',
      title: 'Existing chat',
      archived: false,
      updatedAt: new Date('2026-12-12T00:00:00Z'),
      subjectType: null,
      subjectLabel: null,
    },
  ],
  archived: [],
  readOnly: false,
}

beforeEach(() => {
  overwriteGetLocale(() => testLocale('zh-Hans'))
  vi.mocked(createConversation).mockReset()
  vi.mocked(renameConversation).mockReset()
  vi.mocked(setConversationArchived).mockReset()
})

afterEach(() => {
  cleanup()
  overwriteGetLocale(() => baseLocale)
})

describe('ConversationList 出错提示、页面语言锁定与防按钮卡死', () => {
  it('新建、改名、归档透传 accountUserId，抛 409/403/500 均按初始语言提示且恢复按钮可点击', async () => {
    render(
      <WithAccount userId="user-a">
        <ConversationList slug="personal" page={page} />
      </WithAccount>,
    )
    // 另一标签页切了语言，旧页报错仍保持初始语言
    overwriteGetLocale(() => 'en')

    const newBtn = screen.getByRole('button', {
      name: m.ai_chat_new_chat({}, { locale: testLocale('zh-Hans') }),
    }) as HTMLButtonElement
    vi.mocked(createConversation).mockRejectedValueOnce(new Error(ACCOUNT_SWITCHED))
    fireEvent.click(newBtn)
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        m.account_errors_account_switched({}, { locale: testLocale('zh-Hans') }),
      ),
    )
    expect(newBtn.disabled).toBe(false)
    expect(createConversation).toHaveBeenCalledWith({
      data: { slug: 'personal', accountUserId: 'user-a' },
    })

    // 改名遇到封禁：显示封禁提示，保存按钮不卡死
    fireEvent.click(screen.getByRole('button', { name: m.ai_chat_rename() }))
    const input = screen.getByLabelText(m.ai_chat_title_label()) as HTMLInputElement
    fireEvent.change(input, { target: { value: 'Renamed' } })
    vi.mocked(renameConversation).mockRejectedValueOnce(
      redirect({ href: '/zh-hans/login?error=USER_BANNED' }),
    )
    const saveBtn = screen.getByRole('button', { name: m.ai_chat_save() }) as HTMLButtonElement
    fireEvent.click(saveBtn)
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        m.account_errors_user_banned({}, { locale: testLocale('zh-Hans') }),
      ),
    )
    expect(saveBtn.disabled).toBe(false)
    expect(renameConversation).toHaveBeenCalledWith({
      data: {
        slug: 'personal',
        conversationId: page.active[0]?.id,
        title: 'Renamed',
        accountUserId: 'user-a',
      },
    })

    // 取消编辑后归档遇到 500：显示通用失败提示且按钮恢复可点
    fireEvent.click(screen.getByRole('button', { name: m.ai_chat_cancel() }))
    const archiveBtn = screen.getByRole('button', {
      name: m.ai_chat_archive(),
    }) as HTMLButtonElement
    vi.mocked(setConversationArchived).mockRejectedValueOnce(new Error('500'))
    fireEvent.click(archiveBtn)
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        m.conversation_error_unknown({}, { locale: testLocale('zh-Hans') }),
      ),
    )
    expect(archiveBtn.disabled).toBe(false)
    expect(setConversationArchived).toHaveBeenCalledWith({
      data: {
        slug: 'personal',
        conversationId: page.active[0]?.id,
        archived: true,
        accountUserId: 'user-a',
      },
    })
  })
})
