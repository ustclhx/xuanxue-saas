// @vitest-environment happy-dom

import { redirect } from '@tanstack/react-router'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ACCOUNT_SWITCHED } from '@xuanxue/auth/account-user'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '../../paraglide/messages.js'
import { baseLocale, overwriteGetLocale } from '../../paraglide/runtime.js'
import { testLocale } from '../i18n/test-locales.ts'
import { ToolContext } from '../tools/context.tsx'
import { TOOL_EVENT_FIELDS, toolEventPayload } from '../tools/events.ts'
import { TextField, ToolForm } from '../tools/form.tsx'
import { resetViewer } from '../workspace/viewer-store.ts'
import type { BirthProfile } from './schema.ts'

// add-birth-profiles-daily-horoscope tasks 6.1 / 6.2 / 6.3 / 6.5：工具表单的档案入口。
const fns = vi.hoisted(() => ({
  getViewerSpaces: vi.fn(),
  pickBirthProfiles: vi.fn(),
  createBirthProfile: vi.fn(),
}))
vi.mock('../workspace/viewer.functions.ts', () => ({ getViewerSpaces: fns.getViewerSpaces }))
vi.mock('./profiles.functions.ts', () => ({
  pickBirthProfiles: fns.pickBirthProfiles,
  createBirthProfile: fns.createBirthProfile,
}))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  createLink:
    () =>
    ({ children }: { children: ReactNode }) => <a href="/app">{children}</a>,
  useRouter: () => undefined,
}))

const { ProfileBar } = await import('./profile-bar.tsx')
// 预先加载按需块，lazy() 在测试中立即可用（真实页面在点击时才加载）
await import('./profile-picker-panel.tsx')

// 对话框的 motion 动效在 happy-dom 中走原生 Animation，卸载时 cancel() 会抛出未处理的 AbortError；
// 去掉原生实现，motion 改用 JS 动画
;(Element.prototype as { animate?: unknown }).animate = undefined

const SIGNED_IN = {
  signedIn: true,
  name: 'Owner',
  spaces: [{ id: 'w', slug: 'u-owner', name: 'Owner', isPersonal: true }],
}

const EAST: BirthProfile = {
  id: '01890000-0000-7000-8000-000000000001',
  label: 'Mom',
  relation: 'family',
  isDefault: true,
  birth: {
    calendar: 'solar',
    year: 1962,
    month: 9,
    day: 3,
    time: { hour: 6, minute: 15 },
    gender: null,
    location: { city: 'taichung' },
  },
  fullName: null,
  createdAt: '2026-11-14T00:00:00.000Z',
  updatedAt: '2026-11-14T00:00:00.000Z',
}
const WEST: BirthProfile = {
  ...EAST,
  id: '01890000-0000-7000-8000-000000000002',
  label: 'Me',
  relation: 'self',
  birth: {
    calendar: 'solar',
    year: 1987,
    month: 11,
    day: 29,
    time: null,
    gender: null,
    location: null,
  },
  fullName: 'Jane Doe',
}

/** 由用例决定何时返回或失败的列表请求 */
function deferredList() {
  let resolve: (list: BirthProfile[]) => void = () => {}
  let reject: (error: unknown) => void = () => {}
  const promise = new Promise<BirthProfile[]>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  resetViewer()
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('档案入口的显示与按需读取', () => {
  it('未登录时不渲染入口，也不请求档案', async () => {
    fns.getViewerSpaces.mockResolvedValue({ signedIn: false, name: '', spaces: [] })
    const { container } = render(
      <ProfileBar target={{ kind: 'birth', tool: 'bazi', onFill: vi.fn() }} />,
    )
    await waitFor(() => expect(fns.getViewerSpaces).toHaveBeenCalledTimes(1))
    await act(async () => {})
    expect(container.innerHTML).toBe('')
    expect(fns.pickBirthProfiles).not.toHaveBeenCalled()
  })

  it('登录后页面加载不请求档案；每次展开都重新请求，拿到新结果前只显示加载状态', async () => {
    fns.getViewerSpaces.mockResolvedValue(SIGNED_IN)
    fns.pickBirthProfiles.mockResolvedValueOnce([EAST])
    render(<ProfileBar target={{ kind: 'birth', tool: 'bazi', onFill: vi.fn() }} />)
    const open = await screen.findByRole('button', { name: m.profiles_pick() })
    expect(fns.pickBirthProfiles).not.toHaveBeenCalled()
    fireEvent.click(open)
    await screen.findByRole('button', { name: /Mom/ })
    expect(fns.pickBirthProfiles.mock.calls).toEqual([
      [{ data: { slug: 'u-owner', accountUserId: 'w' } }],
    ])
    const next = deferredList()
    fns.pickBirthProfiles.mockReturnValueOnce(next.promise)
    fireEvent.click(open)
    fireEvent.click(open)
    await act(async () => {})
    expect(fns.pickBirthProfiles).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('status').textContent).toBe(m.profiles_pick_loading())
    expect(screen.queryByText('Mom')).toBeNull()
    await act(async () => next.resolve([WEST]))
    await screen.findByRole('button', { name: /Me/ })
    expect(screen.queryByText('Mom')).toBeNull()
  })

  it('页头与入口共用一次 viewer 读取', async () => {
    fns.getViewerSpaces.mockResolvedValue(SIGNED_IN)
    render(
      <>
        <ProfileBar target={{ kind: 'birth', tool: 'bazi', prefix: 'a_', onFill: vi.fn() }} />
        <ProfileBar target={{ kind: 'birth', tool: 'bazi', prefix: 'b_', onFill: vi.fn() }} />
      </>,
    )
    expect(await screen.findAllByRole('button', { name: m.profiles_pick() })).toHaveLength(2)
    expect(fns.getViewerSpaces).toHaveBeenCalledTimes(1)
  })
})

describe('从档案填入', () => {
  it('东方站：填入已有字段，缺性别时提示补全，不猜测', async () => {
    fns.getViewerSpaces.mockResolvedValue(SIGNED_IN)
    fns.pickBirthProfiles.mockResolvedValue([EAST])
    const onFill = vi.fn()
    render(<ProfileBar target={{ kind: 'birth', tool: 'bazi', onFill }} />)
    fireEvent.click(await screen.findByRole('button', { name: m.profiles_pick() }))
    fireEvent.click(await screen.findByRole('button', { name: /Mom/ }))
    expect(onFill).toHaveBeenCalledTimes(1)
    const values = onFill.mock.calls[0]?.[0]
    expect(values).toMatchObject({
      year: '1962',
      month: '9',
      day: '3',
      time: '06:15',
      place: 'taichung',
    })
    expect(values).not.toHaveProperty('gender')
    expect(screen.getByText(m.profiles_filled({ name: 'Mom' }))).toBeTruthy()
    expect(screen.getByText(m.profiles_missing_gender())).toBeTruthy()
  })

  it('西方站：填入日期与全名到所在表单；提交只上报白名单字段', async () => {
    fns.getViewerSpaces.mockResolvedValue(SIGNED_IN)
    fns.pickBirthProfiles.mockResolvedValue([WEST])
    const track = vi.fn()
    const onSubmit = vi.fn()
    const { container } = render(
      <ToolContext value={{ tool: 'numerology-calculator', track }}>
        <ToolForm label="calc" onSubmit={onSubmit}>
          <ProfileBar target={{ kind: 'numerology', date: true, name: true }} />
          <TextField label="name" name="name" />
          <TextField label="date" name="birthDate" type="date" />
          <button type="submit">go</button>
        </ToolForm>
      </ToolContext>,
    )
    fireEvent.click(await screen.findByRole('button', { name: m.profiles_pick() }))
    fireEvent.click(await screen.findByRole('button', { name: /Me/ }))
    const form = container.querySelector('form') as HTMLFormElement
    expect((form.elements.namedItem('birthDate') as HTMLInputElement).value).toBe('1987-11-29')
    expect((form.elements.namedItem('name') as HTMLInputElement).value).toBe('Jane Doe')
    fireEvent.submit(form)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    // 选用与填入档案本身不产生埋点；提交事件不带任何表单值
    expect(track.mock.calls).toEqual([['tool_submit']])
    const payload = toolEventPayload(
      { tool: 'numerology-calculator', site: 'west', locale: 'en' },
      // 即使误传入档案字段，载荷也只保留白名单键
      { block: 'Jane Doe', name: 'Jane Doe', birthDate: '1987-11-29', fullName: 'Jane' } as never,
    )
    for (const key of Object.keys(payload))
      expect(TOOL_EVENT_FIELDS as readonly string[]).toContain(key)
    expect(JSON.stringify(payload)).not.toMatch(/Jane|1987/)
  })
})

describe('另存为档案', () => {
  it('表单不完整时直接提示，不发请求', async () => {
    fns.getViewerSpaces.mockResolvedValue(SIGNED_IN)
    render(
      <form>
        <ProfileBar target={{ kind: 'birth', tool: 'bazi', onFill: vi.fn() }} />
      </form>,
    )
    fireEvent.click(await screen.findByRole('button', { name: m.profiles_save_as() }))
    expect(await screen.findByText(m.profiles_save_incomplete())).toBeTruthy()
    expect(fns.createBirthProfile).not.toHaveBeenCalled()
  })

  it('保存当前输入为新档案，表单内容不变', async () => {
    fns.getViewerSpaces.mockResolvedValue(SIGNED_IN)
    fns.createBirthProfile.mockResolvedValue({ ok: true, value: { ...WEST, label: 'Sam' } })
    const { container } = render(
      <form>
        <ProfileBar target={{ kind: 'numerology', date: true, name: true }} />
        <input name="birthDate" defaultValue="1991-12-24" />
        <input name="name" defaultValue="Sam Lee" />
      </form>,
    )
    fireEvent.click(await screen.findByRole('button', { name: m.profiles_save_as() }))
    const dialog = await screen.findByRole('form', { name: m.profiles_save_title() })
    fireEvent.change(dialog.querySelector('input[name="label"]') as Element, {
      target: { value: 'Sam' },
    })
    fireEvent.submit(dialog)
    expect(await screen.findByText(m.profiles_saved_as({ name: 'Sam' }))).toBeTruthy()
    expect(fns.createBirthProfile.mock.calls[0]?.[0].data).toMatchObject({
      slug: 'u-owner',
      accountUserId: 'w',
      profile: {
        label: 'Sam',
        relation: 'self',
        fullName: 'Sam Lee',
        birth: { calendar: 'solar', year: 1991, month: 12, day: 24, time: null },
      },
    })
    const outer = container.querySelector('form') as HTMLFormElement
    expect((outer.elements.namedItem('birthDate') as HTMLInputElement).value).toBe('1991-12-24')
  })

  it('保存后再展开能看到新档案，不接着用保存前发出、还没返回的列表', async () => {
    fns.getViewerSpaces.mockResolvedValue(SIGNED_IN)
    const saved = { ...WEST, label: 'Sam' }
    fns.createBirthProfile.mockResolvedValue({ ok: true, value: saved })
    const before = deferredList()
    fns.pickBirthProfiles.mockReturnValueOnce(before.promise).mockResolvedValue([EAST, saved])
    render(
      <form>
        <ProfileBar target={{ kind: 'numerology', date: true, name: true }} />
        <input name="birthDate" defaultValue="1991-12-24" />
      </form>,
    )
    const open = await screen.findByRole('button', { name: m.profiles_pick() })
    fireEvent.click(open)
    fireEvent.click(screen.getByRole('button', { name: m.profiles_save_as() }))
    fireEvent.submit(await screen.findByRole('form', { name: m.profiles_save_title() }))
    await screen.findByText(m.profiles_saved_as({ name: 'Sam' }))
    fireEvent.click(open)
    await screen.findByRole('button', { name: /Sam/ })
    await act(async () => before.resolve([EAST]))
    expect(screen.getByRole('button', { name: /Sam/ })).toBeTruthy()
    expect(fns.pickBirthProfiles).toHaveBeenCalledTimes(2)
  })
})

// 公开工具页的输入与结果只在本页（带 `#r=` 的分享地址也不随登录回跳带出去）：登录失效时留在原页提示，不跳登录页。
// 两站各取两种语言，提示按页面语言。
describe.each([
  { page: '/ko/%EB%A7%8C%EC%84%B8%EB%A0%A5', locale: 'ko' },
  { page: '/zh-hant/%E5%85%AB%E5%AD%97%E6%8E%92%E7%9B%A4', locale: 'zh-Hant' },
  { page: '/life-path-number', locale: 'en' },
  { page: '/es/numero-de-vida', locale: 'es' },
] as const)('$page 打开后登录状态变了', ({ page, locale: tag }) => {
  const locale = testLocale(tag)
  const assign = vi.fn()
  beforeEach(() => {
    assign.mockReset()
    overwriteGetLocale(() => locale)
    vi.stubGlobal(
      'location',
      Object.assign(new URL(`http://localhost${page}#r=eyJkYXRlIjoiMTk4Ny0xMS0yOSJ9`), { assign }),
    )
    fns.getViewerSpaces.mockResolvedValue(SIGNED_IN)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    overwriteGetLocale(() => baseLocale)
  })

  const BUTTONS = [
    {
      button: '选档案',
      fail: async (error: unknown) => {
        fns.pickBirthProfiles.mockRejectedValue(error)
        fireEvent.click(await screen.findByRole('button', { name: m.profiles_pick() }))
      },
      retry: m.profiles_pick_error,
    },
    {
      button: '存为新档案',
      fail: async (error: unknown) => {
        fns.createBirthProfile.mockRejectedValue(error)
        fireEvent.click(await screen.findByRole('button', { name: m.profiles_save_as() }))
        fireEvent.submit(await screen.findByRole('form', { name: m.profiles_save_title() }))
      },
      retry: m.profiles_error_generic,
    },
  ]
  const CASES = [
    {
      state: '会话失效',
      error: () => redirect({ href: '/login?redirect=%2F' }),
      text: () => m.account_errors_session_required({}, { locale }),
    },
    {
      state: '封禁',
      error: () => redirect({ href: '/login?error=USER_BANNED' }),
      text: () => m.account_errors_user_banned({}, { locale }),
    },
    {
      // server function 抛出的错误到浏览器只剩 message
      state: '换了账号',
      error: () => new Error(ACCOUNT_SWITCHED),
      text: () => m.account_errors_account_switched({}, { locale }),
    },
    { state: '服务器错误', error: () => new Error('Internal error'), text: null },
  ]
  for (const { button, fail, retry } of BUTTONS)
    for (const { state, error, text } of CASES)
      it(`${button}：${state}时留在原页提示，输入不变`, async () => {
        const { container } = render(
          <form>
            <ProfileBar target={{ kind: 'numerology', date: true, name: true }} />
            <input name="birthDate" defaultValue="1991-12-24" />
          </form>,
        )
        await fail(error())
        const alert = await screen.findByRole('alert')
        expect(alert.textContent).toContain(text?.() ?? retry({}, { locale }))
        expect(assign).not.toHaveBeenCalled()
        expect(container.querySelector<HTMLInputElement>('[name=birthDate]')?.value).toBe(
          '1991-12-24',
        )
      })

  for (const { state, error, text } of CASES)
    it(`先成功展开、收起，${state}后再展开：不显示原账号的档案，提示正确`, async () => {
      fns.pickBirthProfiles.mockResolvedValueOnce([EAST])
      render(<ProfileBar target={{ kind: 'numerology', date: true, name: true }} />)
      const open = await screen.findByRole('button', { name: m.profiles_pick() })
      fireEvent.click(open)
      await screen.findByText('Mom')
      fireEvent.click(open)
      const next = deferredList()
      fns.pickBirthProfiles.mockReturnValueOnce(next.promise)
      fireEvent.click(open)
      await act(async () => {})
      expect(screen.getByRole('status').textContent).toBe(m.profiles_pick_loading())
      expect(screen.queryByText('Mom')).toBeNull()
      await act(async () => next.reject(error()))
      const alert = await screen.findByRole('alert')
      expect(alert.textContent).toBe(text?.() ?? m.profiles_pick_error())
      expect(screen.queryByText('Mom')).toBeNull()
      expect(assign).not.toHaveBeenCalled()
    })

  for (const { state, error, text } of CASES)
    it(`展开后没等返回就收起，${state}后再展开：重新核对，晚到的原账号档案不显示`, async () => {
      const before = deferredList()
      fns.pickBirthProfiles.mockReturnValueOnce(before.promise).mockRejectedValueOnce(error())
      render(<ProfileBar target={{ kind: 'numerology', date: true, name: true }} />)
      const open = await screen.findByRole('button', { name: m.profiles_pick() })
      fireEvent.click(open)
      await waitFor(() => expect(fns.pickBirthProfiles).toHaveBeenCalledTimes(1))
      fireEvent.click(open)
      fireEvent.click(open)
      const alert = await screen.findByRole('alert')
      expect(fns.pickBirthProfiles).toHaveBeenCalledTimes(2)
      await act(async () => before.resolve([EAST]))
      expect(alert.textContent).toBe(text?.() ?? m.profiles_pick_error())
      expect(screen.queryByText('Mom')).toBeNull()
    })
})
