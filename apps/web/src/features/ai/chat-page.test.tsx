// @vitest-environment happy-dom

import { redirect } from '@tanstack/react-router'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ACCOUNT_SWITCHED, ACCOUNT_USER_HEADER } from '@xuanxue/auth/account-user'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '../../paraglide/messages.js'
import { baseLocale, locales, overwriteGetLocale } from '../../paraglide/runtime.js'
import { usePageAccount } from '../auth/page-account.ts'
import { testLocale } from '../i18n/test-locales.ts'
import { fakeChatServer, startReply } from './chat-test-stream.ts'
import type { StoredMessage } from './conversation.ts'
import { createConversation, setConversationArchived } from './conversations.functions.ts'
import type { PickerModel } from './model-picker.ts'

const state = vi.hoisted(() => ({
  /** getChatMessage 依次返回的结果；为 Error 时抛出，用尽后返回 null */
  stored: [] as unknown[],
  storedCalls: [] as unknown[],
  text: {
    thinking: { default: 'off', userToggle: false },
    reasoning: { display: false },
    followUps: { enabled: false },
  },
}))

vi.mock('../../server/template-config.ts', () => ({ templateConfig: { ai: { text: state.text } } }))
vi.mock('../analytics/track.ts', () => ({ trackEvent: vi.fn() }))
vi.mock('./conversations.functions.ts', () => ({
  getChatMessage: vi.fn(async (input: unknown) => {
    state.storedCalls.push(input)
    const next = state.stored.shift()
    if (next instanceof Error) throw next
    return next ?? null
  }),
  renameConversation: vi.fn(async () => ({ ok: true })),
  createConversation: vi.fn(),
  setConversationArchived: vi.fn(),
}))
vi.mock('./subject-chat.functions.ts', () => ({
  getFollowUps: vi.fn(async () => ({ questions: [] })),
  setMessageFeedback: vi.fn(),
}))
vi.mock('../marketing/pricing-snapshot.ts', () => ({ pricingSnapshot: { plans: [] } }))
vi.mock('./chat-cost.functions.ts', () => ({
  getChatCostContext: vi.fn(async () => ({
    availableCredits: 100,
    prefixChars: 0,
    minOutputTokens: 256,
  })),
}))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children, to, ...props }: { children: React.ReactNode; to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
  useRouterState: () => undefined,
}))

import { AppShellBarContext } from '../app-shell/bar.tsx'
import { getChatCostContext } from './chat-cost.functions.ts'
import { ChatPage } from './chat-page.tsx'

const model: PickerModel = {
  id: 'm',
  key: 'deepseek',
  pricing: { mode: 'per_call', credits: 1 },
  supportsThinking: true,
}

function renderPage(
  options: {
    models?: readonly PickerModel[]
    stored?: readonly StoredMessage[]
    readOnly?: boolean
  } = {},
) {
  return render(
    <ChatPage
      slug="personal"
      conversation={{ id: 'c', title: 'Test' }}
      storedMessages={options.stored ?? []}
      models={options.models ?? [model]}
      readOnly={options.readOnly ?? false}
    />,
  )
}

const input = () => screen.getByRole('textbox', { name: m.chat_ui_message() })
const assistantItems = () =>
  within(screen.getByRole('list', { name: m.chat_ui_messages() })).getAllByRole('listitem', {
    name: m.chat_ui_assistant(),
  })

async function send(text: string) {
  fireEvent.change(input(), { target: { value: text } })
  fireEvent.keyDown(input(), { key: 'Enter' })
}

const reply = (id: string, text: string, status: StoredMessage['status']): StoredMessage => ({
  id,
  role: 'assistant',
  parts: [{ type: 'text', text }],
  status,
})

// happy-dom 的 Web Animations 在取消时让 finished 拒绝（未处理）；去掉 animate，motion 改用脚本动画
Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true })

beforeEach(() => {
  state.stored = []
  state.storedCalls = []
  overwriteGetLocale(() => baseLocale)
  state.text.thinking.userToggle = false
  state.text.thinking.default = 'off'
  state.text.reasoning.display = false
  window.scrollTo = vi.fn() as typeof window.scrollTo
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  overwriteGetLocale(() => baseLocale)
})

describe('没有可用模型', () => {
  it('以多语言空态取代输入框，历史消息照常显示', () => {
    renderPage({ models: [], stored: [reply('a1', 'Earlier answer', 'completed')] })
    expect(screen.getByTestId('chat-unavailable').textContent).toContain(
      m.ai_chat_unavailable_body(),
    )
    expect(screen.queryByRole('textbox', { name: m.chat_ui_message() })).toBeNull()
    expect(assistantItems()).toHaveLength(1)
    cleanup()
    renderPage()
    expect(input()).toBeTruthy()
  })
})

describe('页面标题', () => {
  it('对话标题在两种布局下都是唯一的 h1，按工具行内容标题取 subtitle 半粗、单行截断', () => {
    renderPage()
    const [topbar] = screen.getAllByRole('heading', { level: 1 })
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(topbar?.textContent).toBe('Test')
    expect(topbar?.className).toContain('text-subtitle')
    expect(topbar?.className).toContain('font-semibold')
    expect(topbar?.className).not.toContain('text-heading-lg')
    expect(topbar?.className).toContain('truncate')
    cleanup()
    render(
      <AppShellBarContext.Provider value={{ title: null, actions: null, progress: null }}>
        <ChatPage
          slug="personal"
          conversation={{ id: 'c', title: 'Test' }}
          storedMessages={[]}
          models={[model]}
          readOnly={false}
        />
      </AppShellBarContext.Provider>,
    )
    const [inShell] = screen.getAllByRole('heading', { level: 1 })
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(inShell?.className).toContain('text-subtitle')
    expect(inShell?.className).toContain('font-semibold')
    expect(inShell?.className).toContain('truncate')
  })
})

describe('Thinking 开关', () => {
  it('仅模板允许且模型支持时显示，初始值遵循模板默认', () => {
    renderPage()
    expect(screen.queryByRole('switch')).toBeNull()
    cleanup()
    state.text.thinking.userToggle = true
    state.text.thinking.default = 'on'
    renderPage()
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true')
    cleanup()
    renderPage({ models: [{ ...model, supportsThinking: false }] })
    expect(screen.queryByRole('switch')).toBeNull()
  })

  it.each([true, false])('模型可控=%s 时请求体只携带允许的 thinking', async (supportsThinking) => {
    state.text.thinking.userToggle = true
    state.text.thinking.default = 'on'
    const server = fakeChatServer()
    vi.stubGlobal('fetch', server.fetch)
    renderPage({ models: [{ ...model, supportsThinking }] })
    await send('hi')
    await waitFor(() => expect(server.streams).toHaveLength(1))
    const body = server.streams[0]?.body
    expect(body).toMatchObject({ modelId: 'm', message: { parts: [{ type: 'text', text: 'hi' }] } })
    if (supportsThinking) expect(body).toHaveProperty('thinking', true)
    else expect(body).not.toHaveProperty('thinking')
  })
})

describe('消息状态', () => {
  it('停止后显示已停止且保留已生成的正文，输入区换回发送', async () => {
    const server = fakeChatServer({ stopStatus: 'aborted' })
    vi.stubGlobal('fetch', server.fetch)
    renderPage()
    await send('Write a story')
    await waitFor(() => expect(server.streams).toHaveLength(1))
    const stream = server.streams[0]
    if (!stream) throw new Error('no stream')
    act(() => {
      startReply(stream, 'r1')
      stream.send({ type: 'text-start', id: 't1' })
      stream.send({ type: 'text-delta', id: 't1', delta: 'Partial answer' })
    })
    await waitFor(() => expect(assistantItems()[0]?.textContent).toContain('Partial answer'))
    fireEvent.click(screen.getByRole('button', { name: m.chat_ui_stop() }))
    await waitFor(() => expect(server.stops).toEqual(['/api/ai/chat/r1/stop']))
    await waitFor(() =>
      expect(assistantItems()[0]?.textContent).toContain(m.chat_ui_status_stopped()),
    )
    expect(assistantItems()[0]?.textContent).toContain('Partial answer')
    expect(screen.getByRole('button', { name: m.chat_ui_send() })).toBeTruthy()
    expect(stream.aborted).toBe(true)
  })

  it('收到 start 之前停止：按本轮请求 ID 通知服务端（issue #362）', async () => {
    const server = fakeChatServer({ stopStatus: 'aborted' })
    vi.stubGlobal('fetch', server.fetch)
    renderPage()
    await send('Write a story')
    await waitFor(() => expect(server.streams).toHaveLength(1))
    const stream = server.streams[0]
    if (!stream) throw new Error('no stream')
    const requestId = stream.body.requestId
    expect(requestId).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/))
    fireEvent.click(screen.getByRole('button', { name: m.chat_ui_stop() }))
    await waitFor(() => expect(server.stops).toEqual(['/api/ai/chat/stop']))
    expect(server.stopBodies[0]).toEqual({ slug: 'personal', conversationId: 'c', requestId })
    await waitFor(() => expect(screen.getByRole('button', { name: m.chat_ui_send() })).toBeTruthy())
    expect(stream.aborted).toBe(true)
    expect(screen.queryByRole('alert')).toBeNull()

    // 下一轮使用新的请求 ID
    await send('Another one')
    await waitFor(() => expect(server.streams).toHaveLength(2))
    expect(server.streams[1]?.body.requestId).not.toBe(requestId)
  })

  it('停止接口失败时提示可能仍在后台生成', async () => {
    const server = fakeChatServer({ stopFails: true })
    vi.stubGlobal('fetch', server.fetch)
    renderPage()
    await send('Write a story')
    await waitFor(() => expect(server.streams).toHaveLength(1))
    const stream = server.streams[0]
    if (!stream) throw new Error('no stream')
    act(() => {
      startReply(stream, 'r1')
      stream.send({ type: 'text-start', id: 't1' })
      stream.send({ type: 'text-delta', id: 't1', delta: 'Partial' })
    })
    await waitFor(() => expect(assistantItems()[0]?.textContent).toContain('Partial'))
    fireEvent.click(screen.getByRole('button', { name: m.chat_ui_stop() }))
    expect((await screen.findByRole('alert')).textContent).toContain(m.chat_ui_stop_failed())
    expect(stream.aborted).toBe(true)
  })

  it('失败与未完成的历史回复显示状态与说明，正文保留', () => {
    renderPage({
      stored: [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Q1' }], status: 'completed' },
        reply('a1', 'Half of it', 'failed'),
        { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Q2' }], status: 'completed' },
        reply('a2', 'Cut off', 'streaming'),
      ],
    })
    const [failed, incomplete] = assistantItems()
    expect(failed?.textContent).toContain('Half of it')
    expect(failed?.textContent).toContain(m.chat_ui_status_failed())
    expect(failed?.textContent).toContain(m.chat_ui_status_failed_detail())
    expect(incomplete?.textContent).toContain('Cut off')
    expect(incomplete?.textContent).toContain(m.chat_ui_status_incomplete())
  })

  // 按实际编译的语言逐一切换：只编译单一语言的衍生项目也验证这三项；预期值显式取目标语言
  // （地区语言可以复用同一翻译，不要求与默认语言不同）
  it.each([...locales])('界面语言为 %s 时，失败、已停止与发送按钮使用该语言的文案', (locale) => {
    overwriteGetLocale(() => locale)
    const failedText = m.chat_ui_status_failed({}, { locale })
    const stoppedText = m.chat_ui_status_stopped({}, { locale })
    const sendText = m.chat_ui_send({}, { locale })
    renderPage({ stored: [reply('a1', 'Answer', 'failed'), reply('a2', 'Answer', 'aborted')] })
    const [failed, stopped] = assistantItems()
    expect(failed?.textContent).toContain(failedText)
    expect(stopped?.textContent).toContain(stoppedText)
    expect(screen.getByRole('button', { name: sendText })).toBeTruthy()
  })
})

describe('复制回复', () => {
  it('写入回复的 Markdown 原文并播报', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    renderPage({ stored: [reply('a1', '**Bold** and `code`', 'completed')] })
    const item = assistantItems()[0]
    if (!item) throw new Error('no reply')
    fireEvent.click(within(item).getByRole('button', { name: m.chat_ui_copy_reply() }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('**Bold** and `code`'))
    await waitFor(() => expect(item.textContent).toContain(m.chat_ui_copied()))
  })
})

describe('只读空间与错误', () => {
  it('只读空间不能发送', () => {
    const server = fakeChatServer()
    vi.stubGlobal('fetch', server.fetch)
    renderPage({ readOnly: true })
    expect((input() as HTMLTextAreaElement).disabled).toBe(true)
    expect(
      (screen.getByRole('button', { name: m.chat_ui_send() }) as HTMLButtonElement).disabled,
    ).toBe(true)
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(server.streams).toHaveLength(0)
    expect(screen.getByText(m.chat_ui_read_only())).toBeTruthy()
  })

  it('余额不足：输入区上方显示原因与数值，弹出余额不足弹窗，可再次打开', async () => {
    const server = fakeChatServer({
      reject: {
        status: 402,
        json: {
          error: {
            code: 'INSUFFICIENT_CREDITS',
            message: 'Insufficient credits',
            details: { estimatedCredits: 8, availableCredits: 2 },
          },
        },
      },
    })
    vi.stubGlobal('fetch', server.fetch)
    renderPage()
    await send('Too expensive')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(m.chat_error_insufficient_credits())
    expect(alert.textContent).toContain(
      m.billing_credit_guide_amounts({ estimatedCredits: '8', availableCredits: '2' }),
    )
    expect(within(alert).queryByRole('link', { name: m.chat_ui_go_billing() })).toBeNull()
    await screen.findByRole('dialog')
    // 被拒的消息放回草稿（弹窗为模态，页面其余部分对读屏隐藏，直接取元素）
    expect(document.querySelector('textarea')?.value).toBe('Too expensive')
  })

  it('刚登录、积分还在到账时被拒：先等，不弹购买；到账后撤掉提示，仍不够才弹', async () => {
    const server = fakeChatServer({
      reject: {
        status: 402,
        json: {
          error: {
            code: 'INSUFFICIENT_CREDITS',
            details: { estimatedCredits: 8, availableCredits: 0, creditsPending: true },
          },
        },
      },
    })
    vi.stubGlobal('fetch', server.fetch)
    const cost = (availableCredits: number, creditsPending: boolean) =>
      vi.mocked(getChatCostContext).mockResolvedValue({
        availableCredits,
        creditsPending,
        prefixChars: 0,
        minOutputTokens: 256,
      })
    cost(0, true)
    renderPage()
    vi.useFakeTimers()
    try {
      await send('Hello')
      await act(() => vi.advanceTimersByTimeAsync(4_000))
      expect(screen.getByText(m.billing_signup_wait())).toBeTruthy()
      expect(screen.queryByRole('dialog')).toBeNull()
      cost(20, false)
      await act(() => vi.advanceTimersByTimeAsync(2_000))
      expect(screen.queryByText(m.billing_signup_wait())).toBeNull()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(document.querySelector('textarea')?.value).toBe('Hello')

      cost(3, false)
      await send('Hello again')
      await act(() => vi.advanceTimersByTimeAsync(2_000))
      expect(screen.getByRole('dialog')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('欠费保留账单入口，不显示余额数值', async () => {
    const server = fakeChatServer({
      reject: {
        status: 402,
        json: {
          error: { code: 'CREDIT_DEBT', details: { estimatedCredits: 8, availableCredits: 2 } },
        },
      },
    })
    vi.stubGlobal('fetch', server.fetch)
    renderPage()
    await send('Hello')
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByRole('link', { name: m.chat_ui_go_billing() })).toBeTruthy()
    expect(alert.textContent).not.toContain(m.chat_ui_credits_reopen())
  })
})

describe('状态播报', () => {
  it('submitted → streaming（多次正文更新）→ ready 只写入两次：正在生成、已完成', async () => {
    const server = fakeChatServer()
    vi.stubGlobal('fetch', server.fetch)
    const { container } = renderPage()
    const region = container.querySelector('[data-chat-announcer]')
    if (!region) throw new Error('no status region')
    expect(region.getAttribute('role')).toBe('status')
    // 消息列表本身不是实时区域
    const writes: string[] = []
    const observer = new MutationObserver(() => {
      const text = region.textContent ?? ''
      if (writes.at(-1) !== text) writes.push(text)
    })
    observer.observe(region, { childList: true, characterData: true, subtree: true })
    await send('Hi')
    await waitFor(() => expect(server.streams).toHaveLength(1))
    const stream = server.streams[0]
    if (!stream) throw new Error('no stream')
    act(() => {
      startReply(stream, 'r1')
      stream.send({ type: 'text-start', id: 't1' })
    })
    for (const delta of ['One', ' two', ' three'])
      await act(async () => {
        stream.send({ type: 'text-delta', id: 't1', delta })
        await new Promise((resolve) => setTimeout(resolve, 60))
      })
    act(() => {
      stream.send({ type: 'text-end', id: 't1' })
      stream.finish()
    })
    await waitFor(() => expect(region.textContent).toBe(m.chat_ui_announce_done()))
    observer.disconnect()
    expect(writes).toEqual([m.chat_ui_announce_generating(), m.chat_ui_announce_done()])
    expect(screen.getByRole('list', { name: m.chat_ui_messages() }).getAttribute('aria-live')).toBe(
      null,
    )
  })
})

describe('回复结束后与保存的消息对齐', () => {
  const saved = (
    id: string,
    text: string,
    status: StoredMessage['status'],
    credits: number | null = 3,
  ) => ({
    id,
    role: 'assistant',
    parts: [{ type: 'text', text }],
    status,
    credits,
    modelKey: 'deepseek',
  })

  async function streamReply(text: string) {
    const server = fakeChatServer({ stopStatus: 'aborted' })
    vi.stubGlobal('fetch', server.fetch)
    renderPage()
    await send('Question')
    await waitFor(() => expect(server.streams).toHaveLength(1))
    const stream = server.streams[0]
    if (!stream) throw new Error('no stream')
    act(() => {
      startReply(stream, 'r1')
      stream.send({ type: 'text-start', id: 't1' })
      stream.send({ type: 'text-delta', id: 't1', delta: text })
    })
    await waitFor(() => expect(assistantItems()[0]?.textContent).toContain(text))
    return { server, stream }
  }

  const meta = (credits: number) =>
    m.chat_ui_reply_meta({ credits: String(credits), model: 'deepseek' })

  it('完成后不刷新即显示消耗积分与模型', async () => {
    state.stored = [saved('r1', 'Full answer', 'completed')]
    const { stream } = await streamReply('Full answer')
    expect(assistantItems()[0]?.textContent).not.toContain(meta(3))
    act(() => {
      stream.send({ type: 'text-end', id: 't1' })
      stream.finish()
    })
    await waitFor(() => expect(assistantItems()[0]?.textContent).toContain(meta(3)))
    expect(state.storedCalls).toEqual([{ data: { slug: 'personal', messageId: 'r1' } }])
  })

  it('停止后正文换成服务端保存的版本，状态为已停止', async () => {
    state.stored = [saved('r1', 'Partial answer and the rest saved by the server', 'aborted', 2)]
    const { server, stream } = await streamReply('Partial answer')
    const markdown = assistantItems()[0]?.querySelector('[id]')
    fireEvent.click(screen.getByRole('button', { name: m.chat_ui_stop() }))
    await waitFor(() => expect(server.stops).toEqual(['/api/ai/chat/r1/stop']))
    await waitFor(() =>
      expect(assistantItems()[0]?.textContent).toContain('and the rest saved by the server'),
    )
    const item = assistantItems()[0]
    expect(item?.textContent).toContain(m.chat_ui_status_stopped())
    expect(item?.textContent).toContain(meta(2))
    expect(stream.aborted).toBe(true)
    // 正文块原地更新，不重新挂载
    if (markdown) expect(item?.contains(markdown)).toBe(true)
  })

  it('结算尚未完成时按退避重读，结束后显示', async () => {
    state.stored = [saved('r1', 'Answer', 'streaming', null), saved('r1', 'Answer', 'completed', 4)]
    const { stream } = await streamReply('Answer')
    act(() => {
      stream.send({ type: 'text-end', id: 't1' })
      stream.finish()
    })
    await waitFor(() => expect(assistantItems()[0]?.textContent).toContain(meta(4)), {
      timeout: 2000,
    })
    expect(state.storedCalls).toHaveLength(2)
  })

  it('读取失败时保留本地正文，不报错', async () => {
    state.stored = [new Error('network'), new Error('network')]
    const { stream } = await streamReply('Local answer')
    act(() => {
      stream.send({ type: 'text-end', id: 't1' })
      stream.finish()
    })
    await waitFor(() => expect(state.storedCalls.length).toBeGreaterThanOrEqual(2), {
      timeout: 2000,
    })
    const item = assistantItems()[0]
    expect(item?.textContent).toContain('Local answer')
    expect(item?.textContent).not.toContain(m.chat_ui_status_failed())
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('旧页面换号、401 保草稿与对话菜单出错提示', () => {
  function WithAccount({ userId, children }: { userId: string; children: React.ReactNode }) {
    usePageAccount(userId)
    return <>{children}</>
  }

  it('懒锁存 usePageAccount 登记的账号，发消息 401/409 均带请求头、留页保草稿并按页面语言提示', async () => {
    overwriteGetLocale(() => testLocale('zh-Hans'))
    const headersSeen: (string | null)[] = []
    const fetchStub = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      headersSeen.push(headers.get(ACCOUNT_USER_HEADER))
      const code = headersSeen.length === 1 ? 'SESSION_REQUIRED' : ACCOUNT_SWITCHED
      const status = headersSeen.length === 1 ? 401 : 409
      return new Response(JSON.stringify({ error: { code, message: code } }), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchStub)

    render(
      <WithAccount userId="user-a">
        <ChatPage
          slug="personal"
          conversation={{ id: 'c', title: 'Test' }}
          storedMessages={[]}
          models={[model]}
          readOnly={false}
        />
      </WithAccount>,
    )
    // 另一标签页切了语言，旧页提示仍按初始语言显示
    overwriteGetLocale(() => 'en')

    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'Keep my draft please' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        m.account_errors_session_required({}, { locale: testLocale('zh-Hans') }),
      ),
    )
    expect(box.value).toBe('Keep my draft please')
    expect(headersSeen[0]).toBe('user-a')

    // 409 换号同样留页保草稿并提示换号
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        m.account_errors_account_switched({}, { locale: testLocale('zh-Hans') }),
      ),
    )
    expect(box.value).toBe('Keep my draft please')
    expect(headersSeen[1]).toBe('user-a')
  })

  it('停止接口返回 409 换号时带请求头并显示换号提示', async () => {
    overwriteGetLocale(() => testLocale('ko'))
    const server = fakeChatServer({ stopStatus: 'aborted' })
    const stopHeaders: (string | null)[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/stop')) {
          stopHeaders.push(new Headers(init?.headers).get(ACCOUNT_USER_HEADER))
          return new Response(JSON.stringify({ error: { code: ACCOUNT_SWITCHED } }), {
            status: 409,
            headers: { 'content-type': 'application/json' },
          })
        }
        return server.fetch(url, init)
      }),
    )
    render(
      <WithAccount userId="user-a">
        <ChatPage
          slug="personal"
          conversation={{ id: 'c', title: 'Test' }}
          storedMessages={[]}
          models={[model]}
          readOnly={false}
        />
      </WithAccount>,
    )
    await send('Prompt to stop')
    await waitFor(() => expect(server.streams).toHaveLength(1))
    const stream = server.streams[0]
    if (!stream) throw new Error('no stream')
    act(() => {
      startReply(stream, 'r1')
      stream.send({ type: 'text-start', id: 't1' })
      stream.send({ type: 'text-delta', id: 't1', delta: 'Partial' })
    })
    await waitFor(() => expect(assistantItems()[0]?.textContent).toContain('Partial'))
    fireEvent.click(
      screen.getByRole('button', { name: m.chat_ui_stop({}, { locale: testLocale('ko') }) }),
    )
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        m.account_errors_account_switched({}, { locale: testLocale('ko') }),
      ),
    )
    expect(stopHeaders).toEqual(['user-a'])
  })

  it('对话菜单新建与归档透传 accountUserId，遇换号/封禁/失败均提示且不卡死', async () => {
    overwriteGetLocale(() => testLocale('zh-Hans'))
    render(
      <WithAccount userId="user-a">
        <ChatPage
          slug="personal"
          conversation={{ id: 'c', title: 'Test' }}
          storedMessages={[]}
          models={[model]}
          readOnly={false}
        />
      </WithAccount>,
    )
    overwriteGetLocale(() => 'en')
    const trigger = screen.getByRole('button', {
      name: m.chat_ui_actions({}, { locale: testLocale('zh-Hans') }),
    })

    vi.mocked(createConversation).mockRejectedValueOnce(new Error(ACCOUNT_SWITCHED))
    fireEvent.pointerDown(trigger)
    fireEvent.click(trigger)
    fireEvent.click(
      await screen.findByRole('menuitem', {
        name: m.chat_ui_new_chat({}, { locale: testLocale('zh-Hans') }),
      }),
    )
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        m.account_errors_account_switched({}, { locale: testLocale('zh-Hans') }),
      ),
    )
    expect(createConversation).toHaveBeenCalledWith({
      data: { slug: 'personal', accountUserId: 'user-a' },
    })

    vi.mocked(setConversationArchived).mockRejectedValueOnce(
      redirect({ href: '/zh-hans/login?error=USER_BANNED' }),
    )
    fireEvent.pointerDown(trigger)
    fireEvent.click(trigger)
    fireEvent.click(
      await screen.findByRole('menuitem', {
        name: m.chat_ui_archive(),
      }),
    )
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        m.account_errors_user_banned({}, { locale: testLocale('zh-Hans') }),
      ),
    )
    expect(setConversationArchived).toHaveBeenCalledWith({
      data: { slug: 'personal', conversationId: 'c', archived: true, accountUserId: 'user-a' },
    })
  })
})
