// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useAppForm } from '@xuanxue/ui'
import { useState } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '../../paraglide/messages.js'
import {
  preloadTurnstile,
  TURNSTILE_SCRIPT_URL,
  TURNSTILE_TOKEN_HEADER,
  useTurnstile,
} from './turnstile.tsx'
import { TURNSTILE_WAIT_TIMEOUT_MS, useAuthRequest } from './use-auth-request.tsx'

// 登录类表单不等人机验证就能点提交：没有令牌不发请求，拿到后只发一次；改内容、点别处、离开都取消。

type Options = Parameters<NonNullable<typeof window.turnstile>['render']>[1]
let widgets: Options[] = []
const widget = () => widgets.at(-1) as Options
const send = vi.fn()

function Form() {
  const turnstile = useTurnstile('site-key', 'sign-in')
  const { error, run, verifying, widget } = useAuthRequest(turnstile)
  const form = useAppForm({
    defaultValues: { email: 'reader@example.test' },
    onSubmit: async () => {
      await run((headers) => send(headers))
    },
  })
  return (
    <form.AppForm>
      <form.Form aria-label="form">
        <p data-testid="error">{error}</p>
        <form.AppField name="email">{(field) => <field.TextField label="email" />}</form.AppField>
        {widget}
        <form.SubmitButton pendingLabel={verifying ? 'verifying' : 'sending'}>go</form.SubmitButton>
      </form.Form>
    </form.AppForm>
  )
}

function Page() {
  const [shown, setShown] = useState(true)
  return (
    <>
      <fieldset>
        {shown ? <Form /> : null}
        <button type="button">other</button>
      </fieldset>
      <button type="button" onClick={() => setShown(false)}>
        leave
      </button>
      <button type="button">theme</button>
    </>
  )
}

const tick = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const issue = async (token: string) => {
  await act(async () => widget().callback(token))
  await tick()
}
const submit = async () => {
  fireEvent.submit(screen.getByRole('form'))
  await tick()
}
const button = (name: string) => screen.getByRole('button', { name })
const email = () => screen.getByLabelText('email') as HTMLInputElement
const sentTokens = () => send.mock.calls.map(([headers]) => headers[TURNSTILE_TOKEN_HEADER])

beforeEach(async () => {
  vi.useFakeTimers()
  widgets = []
  send.mockReset().mockResolvedValue({ data: {}, error: null })
  window.turnstile = {
    render: (_element, options) => String(widgets.push(options)),
    reset: vi.fn(),
    remove: vi.fn(),
  }
  render(<Page />)
  await tick()
})
afterEach(() => {
  cleanup()
  delete window.turnstile
  vi.useRealTimers()
})

describe('提交时还没有令牌', () => {
  it('按钮可点；等待时写明正在验证，拿到令牌只发一次，连点和再次回车不会多发', async () => {
    expect(button('go')).toHaveProperty('disabled', false)
    await submit()
    await submit()
    await submit()
    expect(button('verifying')).toHaveProperty('disabled', true)
    expect(screen.getByRole('status').textContent).toBe(m.auth_verifying())
    expect(send).not.toHaveBeenCalled()
    await issue('first')
    expect(sentTokens()).toEqual(['first'])
    // 用过后换新，新令牌到了不会自己再发
    expect(window.turnstile?.reset).toHaveBeenCalledOnce()
    await issue('second')
    expect(sentTokens()).toEqual(['first'])
    await submit()
    expect(sentTokens()).toEqual(['first', 'second'])
  })

  it('一次按下里触发两次提交，已有令牌时也只发一次', async () => {
    await issue('first')
    const form = screen.getByRole('form')
    fireEvent.submit(form)
    fireEvent.submit(form)
    await tick()
    expect(sentTokens()).toEqual(['first'])
  })

  it('等待中令牌到期重取，只用最后拿到的发一次', async () => {
    await issue('old')
    await act(async () => widget()['expired-callback']())
    await submit()
    expect(send).not.toHaveBeenCalled()
    await issue('new')
    expect(sentTokens()).toEqual(['new'])
  })

  it('页面挂起后回来：手里的令牌已过有效期，换新的再发', async () => {
    await issue('old')
    vi.setSystemTime(Date.now() + 300_000)
    await submit()
    expect(send).not.toHaveBeenCalled()
    expect(window.turnstile?.reset).toHaveBeenCalledOnce()
    await issue('new')
    expect(sentTokens()).toEqual(['new'])
  })
})

describe('取消自动提交', () => {
  it.each([
    ['改了内容', () => fireEvent.input(email(), { target: { value: 'other@example.test' } })],
    ['点了卡片里的其他按钮', () => fireEvent.click(button('other'))],
    ['离开这个表单', () => fireEvent.click(button('leave'))],
    ['离开页面', () => fireEvent(window, new Event('pagehide'))],
  ])('%s：令牌到了也不发', async (_name, leave) => {
    await submit()
    await act(async () => void leave())
    await tick()
    expect(screen.queryByRole('button', { name: 'verifying' })).toBeNull()
    await issue('late')
    expect(send).not.toHaveBeenCalled()
  })

  it('内容没变的输入事件（密码管理器）和切换主题不取消', async () => {
    await submit()
    fireEvent.input(email())
    fireEvent.click(button('theme'))
    await issue('first')
    expect(sentTokens()).toEqual(['first'])
  })
})

describe('等不到令牌', () => {
  it('到时限恢复按钮并提示，内容不丢，不重新开始验证；再点接着等', async () => {
    await submit()
    await tick(TURNSTILE_WAIT_TIMEOUT_MS - 1)
    expect(button('verifying')).toBeTruthy()
    await tick(1)
    expect(button('go')).toHaveProperty('disabled', false)
    expect(screen.getByTestId('error').textContent).toBe(m.auth_error_turnstile_slow())
    expect(email().value).toBe('reader@example.test')
    await submit()
    expect(widgets).toHaveLength(1)
    await issue('late')
    expect(sentTokens()).toEqual(['late'])
  })

  it('验证失败：恢复按钮并提示，再点换一个小组件重试', async () => {
    await submit()
    await act(async () => widget()['error-callback']())
    await tick()
    expect(button('go')).toHaveProperty('disabled', false)
    expect(screen.getByRole('status').textContent).toBe(m.auth_error_turnstile_failed())
    await submit()
    expect(widgets).toHaveLength(2)
    await issue('retried')
    expect(sentTokens()).toEqual(['retried'])
  })

  it('需要勾选：提示在小组件下方，不计时，勾完自动提交', async () => {
    await submit()
    await act(async () => widget()['before-interactive-callback']())
    expect(screen.getByRole('status').textContent).toBe(m.auth_human_verification_tick_box())
    await tick(TURNSTILE_WAIT_TIMEOUT_MS * 3)
    expect(button('verifying')).toBeTruthy()
    await issue('ticked')
    expect(sentTokens()).toEqual(['ticked'])
  })
})

describe('提前下载验证脚本', () => {
  const html = (siteKey: string | null) => {
    const Preload = () => {
      preloadTurnstile(siteKey)
      return <main />
    }
    return renderToString(<Preload />)
  }
  it('服务端输出的页面就带预下载；没有启用人机验证时不带', () => {
    expect(html('site-key')).toContain(`href="${TURNSTILE_SCRIPT_URL}"`)
    expect(html('site-key')).toContain('rel="preload"')
    expect(html(null)).toBe('<main></main>')
  })
})
