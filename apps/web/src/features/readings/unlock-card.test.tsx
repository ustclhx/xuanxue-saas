// @vitest-environment happy-dom

import { notFound, redirect } from '@tanstack/react-router'
import { ACCOUNT_SWITCHED, ACCOUNT_USER_HEADER } from '@xuanxue/auth/account-user'
import { act, StrictMode, useCallback } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '../../paraglide/messages.js'
import type { Locale } from '../../paraglide/runtime.js'
import { createChatContextLink } from '../ai/chat-context.functions.ts'
import { trackEvent, trackProductEvent } from '../analytics/track.ts'
import { checkoutCustomer } from '../billing/customer.functions.ts'
import { testLocale } from '../i18n/test-locales.ts'
import { defaultBirthValues, toShareInput } from '../tools/bazi/birth-form-state.ts'
import { useBirthTool } from '../tools/bazi/use-birth-tool.ts'
import { saveRecord } from '../tools/unlock-records.ts'
import { beginReturn, endUnlockReturn } from '../tools/unlock-return.ts'
import { getViewerSpaces } from '../workspace/viewer.functions.ts'
import { loadViewer, resetViewer } from '../workspace/viewer-store.ts'
import {
  createReadingUnlock,
  getReading,
  getReadingOffer,
  openReadingUnlock,
  type ReadingOffer,
} from './readings.functions.ts'
import { RECOVERY_LIMIT_MS, RECOVERY_READ_MS } from './stream-recovery.ts'
import { ReadingUnlock } from './unlock-card.tsx'
import { checkGuestUnlock, checkReadingOffer } from './unlock-check.functions.ts'

// 付款回跳后等待 webhook 入账（PayPal capture 回调可能晚到数分钟）：
// 前 30 秒每 2 秒、之后每 5 秒轮询余额，约 5 分钟后改为「付款已收到，点此生成」。

vi.mock('../../paraglide/runtime.js', async (original) => {
  const actual = await original<typeof import('../../paraglide/runtime.js')>()
  return { ...actual, getLocale: () => locale }
})
let locale = 'en'
vi.mock('./readings.functions.ts', () => ({
  createReadingUnlock: vi.fn(),
  getReading: vi.fn(),
  getReadingOffer: vi.fn(),
  openReadingUnlock: vi.fn(),
}))
vi.mock('./unlock-check.functions.ts', () => ({
  checkGuestUnlock: vi.fn(),
  checkReadingOffer: vi.fn(),
}))
vi.mock('../workspace/viewer.functions.ts', () => ({ getViewerSpaces: vi.fn() }))
vi.mock('../billing/customer.functions.ts', () => ({ checkoutCustomer: vi.fn() }))
vi.mock('../ai/chat-context.functions.ts', () => ({ createChatContextLink: vi.fn() }))
vi.mock('../analytics/track.ts', () => ({ trackEvent: vi.fn(), trackProductEvent: vi.fn() }))

const KIND = 'numerology-full'
const INPUT = { year: 1987, month: 11, day: 29 }
const offer = (balance: number): ReadingOffer => ({
  available: true,
  comingSoon: false,
  chatAvailable: true,
  credits: 100,
  freeBonus: 0,
  sections: ['Overview'],
  sample: 'A fictional sample paragraph.',
  packs: [{ planPriceId: 'price', provider: 'paypal', credits: 100, amount: 199, currency: 'USD' }],
  plans: [],
  viewer: {
    userId: 'user-a',
    slug: 'me',
    balance,
    subscribed: false,
    signupBonusReason: bonusReason,
  },
})
let bonusReason: 'already_claimed' | 'blacklisted' | null = null

let balance = 0
let container: HTMLDivElement
let root: Root
const fetchMock = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset().mockResolvedValue({ ok: false, status: 500, body: null })
  balance = 0
  bonusReason = null
  locale = 'en'
  vi.mocked(getReadingOffer).mockImplementation(async () => offer(balance))
  vi.mocked(checkReadingOffer).mockImplementation(async (args) => getReadingOffer(args as never))
  vi.mocked(checkGuestUnlock).mockReset().mockResolvedValue({ status: 'guest' })
  vi.mocked(getViewerSpaces)
    .mockReset()
    .mockResolvedValue({ signedIn: false, name: '', spaces: [] })
  vi.mocked(createChatContextLink).mockReset()
  resetViewer()
  endUnlockReturn()
  window.sessionStorage.clear()
  vi.mocked(openReadingUnlock).mockResolvedValue({ kind: KIND } as never)
  window.history.replaceState(null, '', '/?unlock=tok&checkout=success')
  left('tok')
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** 从当前地址离开去登录（没有账号）或付款时留下的填写内容 */
const left = (token: string, userId: string | null = null) =>
  saveRecord({ target: 'reading', kind: KIND, token, userId, share: {}, input: INPUT })
const records = () =>
  Object.keys(window.sessionStorage).filter((key) => key.startsWith('xuanxue.unlock-return.'))

const mount = () =>
  act(async () => root.render(<ReadingUnlock kind={KIND} request={{ input: INPUT, share: {} }} />))
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const button = () =>
  container.querySelector('[data-testid="reading-unlock-button"]') as HTMLButtonElement
const generated = () => fetchMock.mock.calls.filter(([url]) => url === '/api/readings').length

describe('解锁卡付款确认轮询', () => {
  it('前 30 秒每 2 秒一次，之后每 5 秒一次；超过 30 秒入账仍自动生成', async () => {
    await mount()
    const polls = () => vi.mocked(getReadingOffer).mock.calls.length
    const start = polls()
    await advance(30_000)
    expect(polls() - start).toBe(15)
    await advance(10_000)
    expect(polls() - start).toBe(17)
    expect(button().textContent).toBe('Confirming your payment…')

    balance = 100
    await advance(5_000)
    expect(generated()).toBe(1)
  })

  it('约 5 分钟仍未入账时提示「付款已收到，点此生成」，点击不回到积分包，入账后生成', async () => {
    await mount()
    await advance(299_000)
    expect(button().textContent).toBe('Confirming your payment…')
    await advance(1_000)
    expect(button().disabled).toBe(false)
    expect(button().textContent).toBe('Payment received — click to generate')

    // 仍未到账：保留提示，不显示积分包，避免重复付款
    await act(async () => button().click())
    expect(container.querySelector('[data-testid="reading-pack"]')).toBeNull()
    expect(button().textContent).toBe('Payment received — click to generate')
    expect(generated()).toBe(0)

    balance = 100
    await act(async () => button().click())
    expect(generated()).toBe(1)
  })
})

describe('解锁卡内容与完成提示', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/')
    window.sessionStorage.clear()
  })

  const card = () => container.querySelector('[data-testid="reading-unlock"]')

  it('依次显示章节大纲、标明示例的样例段落、积分价格与解锁按钮', async () => {
    balance = 100
    await mount()
    const outline = card()?.querySelector('ol')
    const sample = container.querySelector('[data-testid="reading-sample"]')
    const price = container.querySelector('[data-testid="reading-price"]')
    expect(outline?.textContent).toBe('Overview')
    expect(sample?.textContent).toContain('Sample excerpt (fictional example)')
    expect(sample?.textContent).toContain('A fictional sample paragraph.')
    const follows = (a: Node | null | undefined, b: Node | null | undefined) =>
      Boolean(a && b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(outline, sample)).toBe(true)
    expect(follows(sample, price)).toBe(true)
    expect(follows(price, button())).toBe(true)
  })

  it('报价读取失败时不显示解锁卡', async () => {
    vi.mocked(getReadingOffer).mockRejectedValue(new Error('offline'))
    await mount()
    expect(card()).toBeNull()
    expect(container.querySelector('[data-testid="reading-sample"]')).toBeNull()
  })

  const finish = async (delivery: 'queued' | 'none', saved?: string) => {
    balance = 100
    vi.mocked(getReading).mockResolvedValue({ status: 'ready', content: saved } as never)
    const chunks = [
      'data: {"type":"text-delta","id":"t","delta":"## Overview\\n\\nText"}\n\n',
      'data: {"type":"finish"}\n\n',
    ]
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'x-reading-id': 'r1', 'x-reading-email': delivery }),
      body: new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
          controller.close()
        },
      }),
    })
    await mount()
    await act(async () => button().click())
    await advance(0)
    return container.querySelector('[data-testid="reading-stream"] [role="status"]')?.textContent
  }

  it('报告邮件未交给真实发信通道（none）时只提示已保存，不提邮件', async () => {
    const status = await finish('none')
    expect(status).toBe('Saved to your account.')
    expect(status).not.toMatch(/mail/i)
  })

  it('报告邮件已交给发信通道（queued）时提示已寄出链接', async () => {
    expect(await finish('queued')).toBe("Saved to your account. We've also emailed you a link.")
  })

  const streamText = () => container.querySelector('[data-testid="reading-stream"]')?.textContent

  it('完成后显示服务端保存的正文（v4 兜底修正后的版本）', async () => {
    await finish('none', '## Overview\n\nCorrected body')
    expect(streamText()).toContain('Corrected body')
    expect(streamText()).not.toContain('Text')
  })

  it('没有读到保存的正文时保留流式原文', async () => {
    await finish('none')
    expect(streamText()).toContain('Text')
  })
})

describe('解锁卡埋点', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/')
    window.sessionStorage.clear()
    vi.mocked(trackEvent).mockClear()
    vi.mocked(trackProductEvent).mockClear()
  })

  it('积分不足时点击解锁记录 unlock_click 与付费墙曝光，选积分包记录 checkout_start', async () => {
    vi.mocked(checkoutCustomer).mockResolvedValue({ ok: false } as never)
    await mount()
    await act(async () => button().click())
    expect(trackProductEvent).toHaveBeenCalledWith(
      'unlock_click',
      expect.objectContaining({ tool: KIND, locale: 'en' }),
    )
    // 已登录的点击不计入「从解锁来」的漏斗
    expect(vi.mocked(trackProductEvent).mock.calls[0]?.[1]).not.toHaveProperty('entry')
    expect(trackEvent).toHaveBeenCalledWith('paywall_view')
    expect(trackEvent).not.toHaveBeenCalledWith('generate_start')

    const pack = container.querySelector('[data-testid="reading-pack"]') as HTMLButtonElement
    await act(async () => pack.click())
    expect(trackEvent).toHaveBeenCalledWith('checkout_start', { plan: 'credits-100' })
  })
})

describe('解锁登录回跳后没拿到注册赠送的原因', () => {
  const reason = () => container.querySelector('[data-testid="reading-bonus-reason"]')
  const packs = () => container.querySelectorAll('[data-testid="reading-pack"]').length
  // 触发条件：注册赠送本可让这一份免费（价格 10 ≤ 赠送 15，报价 freeBonus > 0），但新账户余额为 0
  const freeOffer = (patch: Partial<ReadingOffer> = {}) =>
    vi.mocked(getReadingOffer).mockImplementation(async () => ({
      ...offer(balance),
      credits: 10,
      freeBonus: 15,
      packs: [
        { planPriceId: 'price', provider: 'paypal', credits: 100, amount: 199, currency: 'USD' },
      ],
      ...patch,
    }))
  beforeEach(() => {
    vi.mocked(getReadingOffer).mockClear()
    freeOffer()
  })

  it.each([
    ['already_claimed', 'This email has already received signup credits'],
    ['blacklisted', "This email domain isn't eligible for signup credits"],
  ] as const)('%s：积分包上方一句原因，下一步仍是积分包，不生成', async (value, text) => {
    bonusReason = value
    window.history.replaceState(null, '', '/?unlock=tok')
    await mount()
    // 原因文案按需加载（bonus-reason-copy.ts），等动态导入完成
    await vi.waitFor(async () => {
      await advance(0)
      expect(reason()?.textContent).toContain(text)
    })
    expect(packs()).toBeGreaterThan(0)
    expect(generated()).toBe(0)
    // 只有登录回跳的报价请求读取原因
    expect(getReadingOffer).toHaveBeenCalledWith({
      data: { kind: KIND, locale: 'en', bonusReason: true },
    })
  })

  it('价格高于注册赠送（freeBonus 为 0）时只显示常规积分不足，不说原因', async () => {
    bonusReason = 'already_claimed'
    freeOffer({ credits: 16, freeBonus: 0 })
    window.history.replaceState(null, '', '/?unlock=tok')
    await mount()
    await advance(0)
    await advance(0)
    expect(packs()).toBeGreaterThan(0)
    expect(container.textContent).toContain('Not enough credits')
    expect(reason()).toBeNull()
  })

  it('没有原因（仍可领取或已领取）时只显示积分包', async () => {
    window.history.replaceState(null, '', '/?unlock=tok')
    await mount()
    await advance(0)
    expect(packs()).toBeGreaterThan(0)
    expect(reason()).toBeNull()
  })

  it('支付取消回跳不读取、不显示注册赠送原因', async () => {
    bonusReason = 'already_claimed'
    window.history.replaceState(null, '', '/?unlock=tok&checkout=canceled')
    await mount()
    await advance(0)
    expect(packs()).toBeGreaterThan(0)
    expect(reason()).toBeNull()
    expect(getReadingOffer).not.toHaveBeenCalledWith({
      data: expect.objectContaining({ bonusReason: true }),
    })
  })
})

describe('登录回跳后生成成功的 entry（unlock-login-funnel）', () => {
  const stream = () =>
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'x-reading-id': 'r1' }),
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'data: {"type":"text-delta","id":"t","delta":"Text"}\n\ndata: {"type":"finish"}\n\n',
            ),
          )
          controller.close()
        },
      }),
    })

  beforeEach(() => {
    vi.mocked(trackEvent).mockClear()
    vi.mocked(getReading).mockResolvedValue({ status: 'ready', content: 'Text' } as never)
    balance = 100
    stream()
  })

  it('登录回跳（没有 checkout 参数）自动生成成功时带 entry=unlock', async () => {
    window.history.replaceState(null, '', '/?unlock=tok')
    await mount()
    await advance(0)
    expect(trackEvent).toHaveBeenCalledWith('generate_success', { entry: 'unlock' })
  })

  // 组件挂载时报价还是空值：回跳生成须用刚读到的报价去确认报告状态（审查 r1）
  it('登录回跳后输出部分正文再失败：记 generate_fail，不记成功', async () => {
    window.history.replaceState(null, '', '/?unlock=tok')
    vi.mocked(getReading).mockResolvedValue({ status: 'failed', content: null } as never)
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'x-reading-id': 'r1' }),
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'data: {"type":"text-delta","id":"t","delta":"Partial"}\n\ndata: {"type":"error","errorText":"x"}\n\n',
            ),
          )
          controller.close()
        },
      }),
    })
    await mount()
    await advance(0)
    expect(trackEvent).toHaveBeenCalledWith('generate_fail')
    expect(trackEvent).not.toHaveBeenCalledWith('generate_success', expect.anything())
    expect(vi.mocked(getReading).mock.calls[0]?.[0]).toEqual({ data: { slug: 'me', id: 'r1' } })
  })

  it('流中途出错且读不到保存状态：不记成功', async () => {
    window.history.replaceState(null, '', '/?unlock=tok')
    vi.mocked(getReading).mockRejectedValue(new Error('offline'))
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'x-reading-id': 'r1' }),
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'data: {"type":"text-delta","id":"t","delta":"Partial"}\n\ndata: {"type":"error","errorText":"x"}\n\n',
            ),
          )
          controller.close()
        },
      }),
    })
    await mount()
    await advance(0)
    expect(trackEvent).toHaveBeenCalledWith('generate_fail')
    expect(trackEvent).not.toHaveBeenCalledWith('generate_success', expect.anything())
  })

  // 审查 r2：没有错误帧、但保存状态不是 ready（读取失败、仍在生成即截断）时不算成功
  const partialStream = () =>
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'x-reading-id': 'r1' }),
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode('data: {"type":"text-delta","id":"t","delta":"Partial"}\n\n'),
          )
          controller.close()
        },
      }),
    })

  it('部分正文、流无错误帧但读不到保存状态：不记成功', async () => {
    window.history.replaceState(null, '', '/?unlock=tok')
    vi.mocked(getReading).mockRejectedValue(new Error('offline'))
    partialStream()
    await mount()
    await advance(0)
    expect(trackEvent).not.toHaveBeenCalledWith('generate_success', expect.anything())
  })

  it('输出截断、保存状态一直是 generating：不记成功', async () => {
    window.history.replaceState(null, '', '/?unlock=tok')
    vi.mocked(getReading).mockResolvedValue({ status: 'generating', content: null } as never)
    partialStream()
    await mount()
    await advance(10_000)
    expect(trackEvent).not.toHaveBeenCalledWith('generate_success', expect.anything())
  })

  it('支付回跳生成成功时不带 entry', async () => {
    await mount()
    await advance(0)
    expect(trackEvent).toHaveBeenCalledWith('generate_success', {})
  })
})

describe('未登录访客的注册赠送说明（unlock-login-funnel）', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/')
    window.sessionStorage.clear()
    vi.mocked(trackProductEvent).mockClear()
    vi.mocked(createReadingUnlock).mockResolvedValue({ token: 'tok' } as never)
  })

  const withOffer = (patch: Partial<ReadingOffer>) =>
    vi.mocked(getReadingOffer).mockImplementation(async () => ({ ...offer(0), ...patch }))
  // 免费主文案紧挨在价格行之前（首页脚本预算紧，不另加测试标记）
  const headline = () => {
    const previous = container.querySelector(
      '[data-testid="reading-price"]',
    )?.previousElementSibling
    return previous?.classList.contains('text-subtitle') ? previous : null
  }
  const text = () => container.querySelector('[data-testid="reading-unlock"]')?.textContent ?? ''

  it('赠送够付：主文案写赠送与免费，按钮「免费获取」，价格仍在按钮之前可见', async () => {
    withOffer({ viewer: null, credits: 10, freeBonus: 15 })
    await mount()
    // 免费说明的文案按需加载（free-copy.ts）
    await act(() => vi.dynamicImportSettled())
    // 破折号前是不换行空格，折行时留在上一行行尾
    expect(headline()?.textContent).toBe(
      'Eligible first sign\u2011ups get 15 credits\u00a0— so this reading is free',
    )
    expect(container.querySelector('[data-testid="reading-price"]')?.textContent).toContain(
      '10 credits $0.20\u00a0· Future readings use credits',
    )
    expect(button().textContent).toBe('Get it free')
    const price = container.querySelector('[data-testid="reading-price"]')
    expect(price?.textContent).toContain('10 credits')
    expect(price?.textContent).toContain('Future readings use credits')
    expect(
      Boolean(price && price.compareDocumentPosition(button()) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true)
  })

  // keep-all 只给韩语：日文、中文加了会整句不换行而溢出（第三轮截图日文主文案溢出）
  it('主文案只在韩语加 break-keep', async () => {
    for (const [lang, keep] of [
      ['ko', true],
      ['ja', false],
      ['zh-Hans', false],
    ] as const) {
      locale = lang
      withOffer({ viewer: null, credits: 10, freeBonus: 15 })
      await mount()
      await act(() => vi.dynamicImportSettled())
      expect(headline()?.classList.contains('break-keep'), lang).toBe(keep)
      // 日文按短语断行（片假名词不在中间断开）
      expect(headline()?.classList.contains('break-phrase'), lang).toBe(lang === 'ja')
    }
  })

  it('价格高于赠送（后台调价）：不出现免费，与原样一致', async () => {
    withOffer({ viewer: null, credits: 16, freeBonus: 0 })
    await mount()
    // 免费说明的文案按需加载（free-copy.ts）
    await act(() => vi.dynamicImportSettled())
    expect(headline()).toBeNull()
    expect(text()).not.toMatch(/free/i)
    expect(button().textContent).toBe('AI reading · 16 credits')
  })

  it('没有注册赠送时不出现免费', async () => {
    withOffer({ viewer: null, credits: 10, freeBonus: 0 })
    await mount()
    // 免费说明的文案按需加载（free-copy.ts）
    await act(() => vi.dynamicImportSettled())
    expect(headline()).toBeNull()
    expect(text()).not.toMatch(/free/i)
  })

  it('已登录（含积分不足）看到原样', async () => {
    withOffer({ credits: 10, freeBonus: 15 })
    await mount()
    // 免费说明的文案按需加载（free-copy.ts）
    await act(() => vi.dynamicImportSettled())
    expect(headline()).toBeNull()
    expect(button().textContent).toBe('AI reading · 10 credits')
    expect(text()).not.toMatch(/free/i)
  })

  it('未登录点击记录 unlock_click 带 entry=unlock', async () => {
    withOffer({ viewer: null, credits: 10, freeBonus: 15 })
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, assign, pathname: '/', search: '' })
    await mount()
    // 免费说明的文案按需加载（free-copy.ts）
    await act(() => vi.dynamicImportSettled())
    await act(async () => button().click())
    expect(trackProductEvent).toHaveBeenCalledWith(
      'unlock_click',
      expect.objectContaining({ tool: KIND, entry: 'unlock' }),
    )
  })
})

describe('解锁卡付款方式', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/')
    window.sessionStorage.clear()
    vi.mocked(checkoutCustomer)
      .mockReset()
      .mockResolvedValue({ ok: false } as never)
    vi.mocked(createReadingUnlock).mockResolvedValue({ token: 'tok' } as never)
  })

  it('只有一种付款方式时不显示切换，结账使用该方式的价格', async () => {
    await mount()
    await act(async () => button().click())
    expect(container.querySelector('[data-testid="reading-pay-method"]')).toBeNull()
    const pack = container.querySelector('[data-testid="reading-pack"]') as HTMLButtonElement
    await act(async () => pack.click())
    expect(vi.mocked(checkoutCustomer).mock.calls[0]?.[0].data).toMatchObject({
      provider: 'paypal',
      planPriceId: 'price',
    })
  })

  it('Stripe 与 PayPal 都可用时默认按配置顺序选卡，切到 PayPal 后结账使用 PayPal 价格', async () => {
    vi.mocked(getReadingOffer).mockImplementation(async () => ({
      ...offer(0),
      packs: [
        {
          planPriceId: 'stripe-100',
          provider: 'stripe',
          credits: 100,
          amount: 199,
          currency: 'USD',
        },
        {
          planPriceId: 'paypal-100',
          provider: 'paypal',
          credits: 100,
          amount: 199,
          currency: 'USD',
        },
      ],
    }))
    await mount()
    await act(async () => button().click())
    const methods = [
      ...container.querySelectorAll('[data-testid="reading-pay-method"]'),
    ] as HTMLInputElement[]
    expect(methods.map((item) => item.checked)).toEqual([true, false])
    expect(container.querySelectorAll('[data-testid="reading-pack"]')).toHaveLength(1)
    await act(async () => methods[1]?.click())
    expect(methods.map((item) => item.checked)).toEqual([false, true])
    await act(async () =>
      (container.querySelector('[data-testid="reading-pack"]') as HTMLButtonElement).click(),
    )
    expect(vi.mocked(checkoutCustomer).mock.calls[0]?.[0].data).toMatchObject({
      provider: 'paypal',
      planPriceId: 'paypal-100',
    })
  })
})

describe('积分不足时提供订阅（enable-subscriptions-daily-credits 4.3）', () => {
  const stripePack = {
    planPriceId: 'stripe-100',
    provider: 'stripe',
    credits: 100,
    amount: 6500,
    currency: 'TWD',
  }
  const plus = {
    key: 'plus',
    name: 'Plus',
    planPriceId: 'plus-twd',
    provider: 'stripe',
    credits: 400,
    amount: 16200,
    currency: 'TWD',
  }
  beforeEach(() => {
    window.history.replaceState(null, '', '/')
    window.sessionStorage.clear()
    vi.mocked(checkoutCustomer)
      .mockReset()
      .mockResolvedValue({ ok: false } as never)
    vi.mocked(createReadingUnlock).mockResolvedValue({ token: 'tok' } as never)
    vi.mocked(getReadingOffer).mockImplementation(async () => ({
      ...offer(balance),
      packs: [
        stripePack,
        {
          ...stripePack,
          planPriceId: 'paypal-100',
          provider: 'paypal',
          amount: 199,
          currency: 'USD',
        },
      ],
      plans: [plus],
    }))
  })

  it('同时列出积分包与订阅档位；选订阅以 Stripe 订阅价格结账并带回跳地址', async () => {
    locale = 'zh-Hant'
    await mount()
    await act(async () => button().click())
    expect(container.querySelectorAll('[data-testid="reading-pack"]')).toHaveLength(1)
    const plans = [...container.querySelectorAll('[data-testid="reading-plan"]')]
    expect(plans).toHaveLength(1)
    expect(plans[0]?.textContent).toContain('進階版 · 每月 400 積分')
    expect(plans[0]?.textContent).toContain('NT$162/月')
    expect(container.textContent).toContain('每月自動續費，可隨時取消')
    await act(async () => (plans[0] as HTMLButtonElement).click())
    expect(vi.mocked(checkoutCustomer).mock.calls[0]?.[0].data).toMatchObject({
      provider: 'stripe',
      planPriceId: 'plus-twd',
      returnTo: '/?unlock=tok',
    })
    expect(trackEvent).toHaveBeenCalledWith('checkout_start', { plan: 'plus' })
  })

  it('切到 PayPal 时不显示订阅（PayPal 只卖积分包）', async () => {
    await mount()
    await act(async () => button().click())
    const methods = [
      ...container.querySelectorAll('[data-testid="reading-pay-method"]'),
    ] as HTMLInputElement[]
    await act(async () => methods[1]?.click())
    expect(container.querySelector('[data-testid="reading-plans"]')).toBeNull()
    expect(container.querySelectorAll('[data-testid="reading-pack"]')).toHaveLength(1)
  })

  it('订阅首付回跳后轮询到首期积分入账即自动生成', async () => {
    window.history.replaceState(null, '', '/?unlock=tok&checkout=success')
    left('tok')
    await mount()
    expect(generated()).toBe(0)
    // 首期 400 积分由 invoice.paid 入账
    balance = 400
    await advance(2_000)
    expect(generated()).toBe(1)
  })
})

describe('按界面语言结算的价格（localize-checkout-currency）', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/')
    window.sessionStorage.clear()
  })
  const localOffer = (): ReadingOffer => ({
    ...offer(0),
    packs: [
      {
        planPriceId: 'stripe-krw',
        provider: 'stripe',
        credits: 100,
        amount: 2800,
        currency: 'KRW',
      },
      { planPriceId: 'paypal-usd', provider: 'paypal', credits: 100, amount: 199, currency: 'USD' },
    ],
  })

  it('韩语显示韩元实价且不带约值；切到 PayPal 后提示以美元结算并显示美元金额', async () => {
    locale = 'ko'
    vi.mocked(getReadingOffer).mockImplementation(async () => localOffer())
    await mount()
    const price = container.querySelector('[data-testid="reading-price"]')?.textContent ?? ''
    expect(price).toContain('₩2,800')
    expect(price).not.toMatch(/≈|약/)
    await act(async () => button().click())
    expect(container.querySelector('[data-testid="reading-paypal-usd"]')).toBeNull()
    expect(container.querySelector('[data-testid="reading-pack"]')?.textContent).toContain('₩2,800')
    const methods = [
      ...container.querySelectorAll('[data-testid="reading-pay-method"]'),
    ] as HTMLInputElement[]
    await act(async () => methods[1]?.click())
    expect(container.querySelector('[data-testid="reading-paypal-usd"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="reading-pack"]')?.textContent).toContain(
      'US$1.99',
    )
  })

  it('简体显示美元与人民币参考价；英文选择 PayPal 不出现美元结算提示', async () => {
    locale = 'zh-Hans'
    vi.mocked(getReadingOffer).mockImplementation(async () => ({
      ...offer(0),
      packs: [
        { planPriceId: 'usd', provider: 'stripe', credits: 100, amount: 199, currency: 'USD' },
      ],
    }))
    await mount()
    const price = container.querySelector('[data-testid="reading-price"]')?.textContent ?? ''
    expect(price).toContain('US$1.99')
    expect(price).toContain('¥13')
    act(() => root.unmount())
    root = createRoot(container)
    locale = 'en'
    vi.mocked(getReadingOffer).mockImplementation(async () => offer(0))
    await mount()
    await act(async () => button().click())
    expect(container.querySelector('[data-testid="reading-paypal-usd"]')).toBeNull()
  })
})

describe('详批未开放时的结果页', () => {
  const closed = (chatAvailable: boolean): ReadingOffer => ({
    ...offer(0),
    available: false,
    comingSoon: true,
    chatAvailable,
    packs: [],
    viewer: null,
  })

  beforeEach(() => {
    window.history.replaceState(null, '', '/')
    window.sessionStorage.clear()
  })

  it('说明 AI 详批尚未开放，不显示价格或解锁按钮；没有可用模型时隐藏「问 AI」', async () => {
    vi.mocked(getReadingOffer).mockResolvedValue(closed(false))
    await mount()
    const card = container.querySelector('[data-testid="reading-coming-soon"]')
    expect(card?.textContent).toContain("The full AI reading isn't open yet")
    expect(card?.textContent).toContain('free calculation')
    expect(container.querySelector('[data-testid="reading-unlock-button"]')).toBeNull()
    expect(container.querySelector('[data-testid="reading-price"]')).toBeNull()
    expect(container.querySelector('[data-testid="ask-ai-entry"]')).toBeNull()
  })

  it('有可用文本模型时保留「问 AI」入口', async () => {
    vi.mocked(getReadingOffer).mockResolvedValue(closed(true))
    await mount()
    expect(container.querySelector('[data-testid="reading-coming-soon"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="ask-ai-entry"]')).not.toBeNull()
  })

  it.each([false, true])('韩语合盘卡与追问入口使用合规文案（已开放 %s）', async (available) => {
    locale = 'ko'
    vi.mocked(getReadingOffer).mockResolvedValue(available ? offer(0) : closed(true))
    await act(async () =>
      root.render(<ReadingUnlock kind="saju-compat" request={{ input: INPUT, share: {} }} />),
    )
    const card = container.querySelector(
      available ? '[data-testid="reading-unlock"]' : '[data-testid="reading-coming-soon"]',
    )
    expect(card?.textContent).toContain(available ? '자기 탐색' : '공개를 준비하고 있습니다.')
    expect(container.querySelector('[data-testid="ask-ai-button"]')?.textContent).toBe(
      '이 결과에 관해 질문하기',
    )
    expect(container.textContent).not.toMatch(/\bAI\b/)
  })
})

describe('旧页面换号、登录失效、封禁与访客中途登老号防护', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/life-path-number')
    window.sessionStorage.clear()
    vi.mocked(createReadingUnlock).mockReset()
    vi.mocked(checkoutCustomer).mockReset()
    vi.mocked(getReadingOffer).mockClear()
    vi.mocked(checkReadingOffer).mockReset()
    vi.mocked(checkReadingOffer).mockImplementation(async () => offer(balance))
    vi.mocked(checkGuestUnlock).mockReset().mockResolvedValue({ status: 'guest' })
  })

  it('已登录页点解锁走 checkReadingOffer，409 换号留页提示且不调 /api/readings', async () => {
    locale = 'zh-Hans'
    balance = 200
    vi.mocked(checkReadingOffer).mockRejectedValueOnce(new Error(ACCOUNT_SWITCHED))
    await mount()
    // 另一标签页切了语言，本页报错仍保持打开时的语言
    locale = 'en'
    await act(async () => button().click())
    expect(checkReadingOffer).toHaveBeenCalledWith({
      data: { kind: KIND, locale: 'zh-Hans', accountUserId: 'user-a' },
    })
    const alert = container.querySelector('[data-testid="reading-unlock"] [role="alert"]')
    expect(alert?.textContent).toBe(
      m.account_errors_account_switched({}, { locale: 'zh-Hans' as Locale }),
    )
    // 换号提示不渲染无意义的重试按钮
    expect(alert?.querySelector('button')).toBeNull()
    expect(generated()).toBe(0)
  })

  it('已登录页点解锁遇 401 过期或 403 封禁：留在当前页提示，不调 createReadingUnlock 跳登录', async () => {
    locale = 'ko'
    balance = 200
    vi.mocked(checkReadingOffer).mockRejectedValueOnce(redirect({ href: '/ko/login' }))
    await mount()
    await act(async () => button().click())
    const alert = () => container.querySelector('[data-testid="reading-unlock"] [role="alert"]')
    expect(alert()?.textContent).toBe(
      m.account_errors_session_required({}, { locale: 'ko' as Locale }),
    )
    expect(createReadingUnlock).not.toHaveBeenCalled()

    vi.mocked(checkReadingOffer).mockRejectedValueOnce(
      redirect({ href: '/ko/login?error=USER_BANNED' }),
    )
    await act(async () => button().click())
    expect(alert()?.textContent).toBe(m.account_errors_user_banned({}, { locale: 'ko' as Locale }))
    expect(createReadingUnlock).not.toHaveBeenCalled()
  })

  it('已登录页 /api/readings 带账号头；返回 409/403/401 时均留页提示且不跳登录', async () => {
    locale = 'es'
    balance = 200
    await mount()
    for (const [status, code, expected] of [
      [409, ACCOUNT_SWITCHED, m.account_errors_account_switched({}, { locale: testLocale('es') })],
      [403, 'USER_BANNED', m.account_errors_user_banned({}, { locale: testLocale('es') })],
      [
        401,
        'SESSION_REQUIRED',
        m.account_errors_session_required({}, { locale: testLocale('es') }),
      ],
    ] as const) {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status,
        json: async () => ({ error: { code } }),
        body: null,
      })
      await act(async () => button().click())
      const lastInit = fetchMock.mock.calls.at(-1)?.[1] as { headers?: Record<string, string> }
      expect(lastInit?.headers?.[ACCOUNT_USER_HEADER]).toBe('user-a')
      expect(
        container.querySelector('[data-testid="reading-unlock"] [role="alert"]')?.textContent,
      ).toBe(expected)
      expect(createReadingUnlock).not.toHaveBeenCalled()
    }
  })

  it('积分包购买传 accountUserId 并在 409 换号时清 PENDING_KEY、隐藏旧余额 PackChooser', async () => {
    locale = 'zh-Hans'
    balance = 0
    vi.mocked(createReadingUnlock).mockResolvedValueOnce({ token: 'tok-buy' })
    vi.mocked(checkoutCustomer).mockRejectedValueOnce(new Error(ACCOUNT_SWITCHED))
    await mount()
    await act(async () => button().click())
    const pack = container.querySelector('[data-testid="reading-pack"]') as HTMLButtonElement
    expect(pack).not.toBeNull()
    await act(async () => pack.click())
    expect(checkoutCustomer).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ accountUserId: 'user-a', slug: 'me' }),
      }),
    )
    expect(records()).toEqual([])
    expect(container.querySelector('[data-testid="reading-pack"]')).toBeNull()
    expect(
      container.querySelector('[data-testid="reading-unlock"] [role="alert"]')?.textContent,
    ).toBe(m.account_errors_account_switched({}, { locale: testLocale('zh-Hans') }))
  })

  it('结账回跳期间换号/过期/封禁：首查与挂载全部走 checkReadingOffer，绝不走公开 getReadingOffer，三态提示准确并清续跑', async () => {
    for (const [err, expected] of [
      [new Error(ACCOUNT_SWITCHED), m.account_errors_account_switched({}, { locale: 'en' })],
      [redirect({ href: '/login' }), m.account_errors_session_required({}, { locale: 'en' })],
      [
        redirect({ href: '/login?error=USER_BANNED' }),
        m.account_errors_user_banned({}, { locale: 'en' }),
      ],
    ] as const) {
      act(() => root.unmount())
      root = createRoot(container)
      locale = 'en'
      vi.mocked(getReadingOffer).mockClear()
      vi.mocked(checkReadingOffer).mockReset().mockRejectedValueOnce(err)
      endUnlockReturn()
      window.history.replaceState(null, '', '/life-path-number?unlock=tok-ret&checkout=success')
      left('tok-ret', 'user-a')
      await mount()
      await advance(0)
      expect(getReadingOffer).not.toHaveBeenCalled()
      expect(checkReadingOffer).toHaveBeenCalledWith({
        data: { kind: KIND, locale: 'en', accountUserId: 'user-a' },
      })
      expect(records()).toEqual([])
      expect(generated()).toBe(0)
      expect(
        container.querySelector('[data-testid="reading-unlock"] [role="alert"]')?.textContent,
      ).toBe(expected)
    }
  })

  it('结账回跳轮询中途换号/封禁：每次轮询均走 checkReadingOffer 且绝不调公开 getReadingOffer，遇 409 立刻中止轮询', async () => {
    locale = 'en'
    balance = 0
    vi.mocked(getReadingOffer).mockClear()
    vi.mocked(checkReadingOffer)
      .mockReset()
      .mockResolvedValueOnce(offer(0))
      .mockRejectedValueOnce(new Error(ACCOUNT_SWITCHED))
    window.history.replaceState(null, '', '/life-path-number?unlock=tok-poll&checkout=success')
    left('tok-poll', 'user-a')
    await mount()
    await advance(2_000)
    expect(getReadingOffer).not.toHaveBeenCalled()
    expect(checkReadingOffer).toHaveBeenCalledTimes(2)
    expect(generated()).toBe(0)
    expect(
      container.querySelector('[data-testid="reading-unlock"] [role="alert"]')?.textContent,
    ).toBe(m.account_errors_account_switched({}, { locale: 'en' }))
  })

  it('未登录访客页中途登老号或被封禁：点击走 checkGuestUnlock（不调公开 getReadingOffer），拦截并留页提示', async () => {
    locale = 'en'
    vi.mocked(getReadingOffer).mockResolvedValueOnce({ ...offer(0), viewer: null })
    vi.mocked(checkGuestUnlock).mockResolvedValueOnce({ status: 'account_switched' })
    await mount()
    expect(getReadingOffer).toHaveBeenCalledTimes(1)
    await act(async () => button().click())
    expect(checkGuestUnlock).toHaveBeenCalledTimes(1)
    expect(getReadingOffer).toHaveBeenCalledTimes(1)
    expect(generated()).toBe(0)
    expect(createReadingUnlock).not.toHaveBeenCalled()
    expect(
      container.querySelector('[data-testid="reading-unlock"] [role="alert"]')?.textContent,
    ).toBe(m.account_errors_account_switched({}, { locale: 'en' }))

    vi.mocked(checkGuestUnlock).mockResolvedValueOnce({ status: 'banned' })
    await act(async () => button().click())
    expect(
      container.querySelector('[data-testid="reading-unlock"] [role="alert"]')?.textContent,
    ).toBe(m.account_errors_user_banned({}, { locale: 'en' }))
  })

  it('页头已确认访客、卡片延迟挂载后报价返回账号 B：绝不锁存 B，POST /api/readings 0 次且显示换号提示', async () => {
    locale = 'en'
    vi.mocked(getViewerSpaces).mockResolvedValueOnce({ signedIn: false, name: '', spaces: [] })
    await loadViewer()
    vi.mocked(getReadingOffer).mockResolvedValueOnce({
      ...offer(500),
      viewer: {
        userId: 'user-b',
        slug: 'other',
        balance: 500,
        subscribed: false,
        signupBonusReason: null,
      },
    })
    vi.mocked(checkGuestUnlock).mockResolvedValueOnce({ status: 'account_switched' })
    await mount()
    expect(getReadingOffer).toHaveBeenCalledWith({
      data: { kind: KIND, locale: 'en', guest: true },
    })
    await act(async () => button().click())
    expect(generated()).toBe(0)
    expect(checkReadingOffer).not.toHaveBeenCalled()
    expect(
      container.querySelector('[data-testid="reading-unlock"] [role="alert"]')?.textContent,
    ).toBe(m.account_errors_account_switched({}, { locale: 'en' }))

    vi.mocked(createChatContextLink).mockResolvedValueOnce({ status: 'account_switched' })
    await act(async () =>
      (container.querySelector('[data-testid="ask-ai-button"]') as HTMLButtonElement).click(),
    )
    expect(createChatContextLink).toHaveBeenCalledWith({
      data: expect.objectContaining({ expectedGuest: true }),
    })
    expect(vi.mocked(createChatContextLink).mock.calls.at(-1)?.[0]?.data).not.toHaveProperty(
      'accountUserId',
    )
  })

  it('AskAiEntry 透传锁存的 accountUserId，遇换号/过期/封禁原地告警不跳登录', async () => {
    locale = 'zh-Hans'
    balance = 200
    await mount()
    const askBtn = () =>
      container.querySelector('[data-testid="ask-ai-button"]') as HTMLButtonElement
    const askAlert = () =>
      container.querySelector('[data-testid="ask-ai-entry"] [role="alert"]')?.textContent
    for (const [status, expected] of [
      [
        'account_switched',
        m.account_errors_account_switched({}, { locale: testLocale('zh-Hans') }),
      ],
      [
        'session_required',
        m.account_errors_session_required({}, { locale: testLocale('zh-Hans') }),
      ],
      ['banned', m.account_errors_user_banned({}, { locale: testLocale('zh-Hans') })],
    ] as const) {
      vi.mocked(createChatContextLink).mockResolvedValueOnce({ status })
      await act(async () => askBtn().click())
      expect(createChatContextLink).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ accountUserId: 'user-a' }),
      })
      expect(askAlert()).toBe(expected)
      expect(createReadingUnlock).not.toHaveBeenCalled()
    }
  })
})

describe('离开去登录 / 付款再回来（事项 391）', () => {
  const paid = () =>
    vi.mocked(getReadingOffer).mockImplementation(async () => ({
      ...offer(balance),
      packs: [
        { planPriceId: 'price', provider: 'paypal', credits: 100, amount: 199, currency: 'USD' },
      ],
    }))

  it('付款页按返回键、页面从浏览器缓存原样回来：重新加载后按钮可点，再选积分包照常新开一单', async () => {
    window.history.replaceState(null, '', '/')
    window.sessionStorage.clear()
    paid()
    vi.mocked(createReadingUnlock).mockResolvedValue({ token: 'tok' } as never)
    vi.mocked(checkoutCustomer)
      .mockReset()
      .mockResolvedValue({ ok: true, result: { url: '#paying' } } as never)
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    const choose = async () => {
      expect(button().disabled).toBe(false)
      await act(async () => button().click())
      const pack = container.querySelector('[data-testid="reading-pack"]') as HTMLButtonElement
      await act(async () => pack.click())
      await advance(0)
    }
    await mount()
    await choose()
    expect(button().disabled).toBe(true)
    window.dispatchEvent(new Event('pagehide'))
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    expect(reload).toHaveBeenCalledTimes(1)
    delete document.documentElement.dataset.checkingReturn
    act(() => root.unmount())
    root = createRoot(container)
    await mount()
    await choose()
    const ids = vi.mocked(checkoutCustomer).mock.calls.map(([call]) => call?.data.idempotencyKey)
    expect(new Set(ids).size).toBe(2)
    reload.mockRestore()
  })

  it('积分不足回来：价格与积分包进视口，焦点落在选项组；带到位后不再重复', async () => {
    paid()
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    try {
      window.history.replaceState(null, '', '/?unlock=tok')
      // 真实页面由 useShareFragment 或令牌里的发起入口判定为「回来」；这里的令牌是占位值
      beginReturn('reading')
      await mount()
      await advance(100)
      expect(scroll.mock.contexts.at(-1)).toBe(
        container.querySelector('[data-testid="reading-price"]'),
      )
      expect(document.activeElement).toBe(container.querySelector('[data-unlock-focus]'))
      const calls = scroll.mock.calls.length
      await mount()
      await advance(100)
      expect(scroll.mock.calls.length).toBe(calls)
    } finally {
      scroll.mockRestore()
    }
  })

  it('回来途中访客已自己滚动：不移动页面，也不抢焦点', async () => {
    paid()
    document.documentElement.dataset.visitorMoved = ''
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    try {
      window.history.replaceState(null, '', '/?unlock=tok')
      // 真实页面由 useShareFragment 或令牌里的发起入口判定为「回来」；这里的令牌是占位值
      beginReturn('reading')
      await mount()
      await advance(100)
      expect(container.querySelector('[data-testid="reading-pack"]')).not.toBeNull()
      expect(scroll).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(document.body)
    } finally {
      delete document.documentElement.dataset.visitorMoved
      endUnlockReturn()
      scroll.mockRestore()
    }
  })

  describe('访客接管与自动对齐的时限', () => {
    let scroll: ReturnType<typeof vi.spyOn>
    let resized: () => void
    beforeEach(() => {
      paid()
      scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
      vi.stubGlobal(
        'ResizeObserver',
        class {
          active = true
          constructor(callback: () => void) {
            resized = () => this.active && callback()
          }
          observe() {}
          disconnect() {
            this.active = false
          }
        },
      )
      endUnlockReturn()
      window.history.replaceState(null, '', '/?unlock=tok&checkout=success')
      left('tok')
    })
    afterEach(() => {
      delete document.documentElement.dataset.visitorMoved
      scroll.mockRestore()
    })

    for (const event of ['wheel', 'touchmove', 'keydown', 'pointerdown'])
      it(`等待到账时访客操作过（${event}）：之后轮询、到账都不再滚动或移焦点`, async () => {
        await mount()
        await advance(100)
        expect(scroll).toHaveBeenCalled()
        const field = document.body.appendChild(document.createElement('input'))
        field.focus()
        window.dispatchEvent(new Event(event))
        const calls = scroll.mock.calls.length
        await advance(10_000)
        resized()
        await advance(300_000)
        // 移焦点在状态变化后的下一帧
        await advance(100)
        expect(button().disabled).toBe(false)
        expect(scroll).toHaveBeenCalledTimes(calls)
        expect(document.activeElement).toBe(field)
        field.remove()
      })

    it('没有操作：从恢复起最多对齐 15 秒，轮询不重新计时', async () => {
      await mount()
      await advance(14_000)
      resized()
      const before = scroll.mock.calls.length
      await advance(500)
      resized()
      expect(scroll.mock.calls.length).toBeGreaterThan(before)
      await advance(1_000)
      const calls = scroll.mock.calls.length
      resized()
      await advance(20_000)
      resized()
      expect(scroll).toHaveBeenCalledTimes(calls)
    })

    it('超过 15 秒才到账：不滚动，也不把焦点移进卡片', async () => {
      await mount()
      await advance(100)
      const field = document.body.appendChild(document.createElement('input'))
      field.focus()
      await advance(16_000)
      const calls = scroll.mock.calls.length
      expect(button().disabled).toBe(true)
      await advance(300_000)
      // 移焦点在状态变化后的下一帧
      await advance(100)
      expect(button().disabled).toBe(false)
      expect(document.activeElement).toBe(field)
      expect(scroll).toHaveBeenCalledTimes(calls)
      field.remove()
    })
  })

  describe('详批先显示，排盘后算完', () => {
    const profile = {
      ...defaultBirthValues('ja'),
      year: '1988',
      month: '4',
      day: '23',
      time: '14:30',
      gender: 'female' as const,
      place: 'tokyo',
    }
    let chart: (result: string) => void
    let submit: () => void
    const scrolled = vi.fn()
    /** 排盘页：上方结果由 useBirthTool 计算，下方是解锁卡 */
    function ToolPage() {
      const tool = useBirthTool({
        locale: 'ja',
        compute: useCallback(() => new Promise<string>((resolve) => (chart = resolve)), []),
      })
      submit = () => {
        endUnlockReturn()
        const data = new FormData()
        for (const [name, value] of Object.entries({ ...profile, calendar: 'solar' }))
          data.set(name, String(value))
        tool.onSubmit(data)
      }
      return (
        <>
          <div
            id="result"
            ref={(node) => {
              if (node) node.scrollIntoView = scrolled
            }}
          />
          <ReadingUnlock kind={KIND} request={{ input: INPUT, share: {} }} />
        </>
      )
    }

    it('16 秒后才算完：不滚动；访客自己重新提交后照常滚动', async () => {
      endUnlockReturn()
      scrolled.mockReset()
      const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
      balance = 100
      vi.mocked(getReading).mockResolvedValue({ status: 'ready', content: 'Late chart' } as never)
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ 'x-reading-id': 'r1' }),
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                'data: {"type":"text-delta","id":"t","delta":"Late chart"}\n\ndata: {"type":"finish"}\n\n',
              ),
            )
            controller.close()
          },
        }),
      })
      window.sessionStorage.clear()
      window.history.replaceState(null, '', '/?unlock=tok')
      saveRecord({
        target: 'reading',
        kind: KIND,
        token: 'tok',
        userId: null,
        share: toShareInput(profile),
        input: INPUT,
      })
      await act(async () => root.render(<ToolPage />))
      await advance(1_000)
      expect(container.querySelector('[data-testid="reading-stream"]')?.textContent).toContain(
        'Late chart',
      )
      await advance(15_000)
      await act(async () => chart('chart'))
      await advance(100)
      expect(scrolled).not.toHaveBeenCalled()
      await act(async () => submit())
      await act(async () => chart('chart'))
      await advance(100)
      expect(scrolled).toHaveBeenCalledTimes(1)
      scroll.mockRestore()
    })
  })

  it('订阅按钮只在分隔点处换行：名称、积分数与价格各自成段', async () => {
    window.history.replaceState(null, '', '/')
    window.sessionStorage.clear()
    locale = 'ja'
    vi.mocked(getReadingOffer).mockImplementation(async () => ({
      ...offer(balance),
      packs: [],
      plans: [
        {
          key: 'plus',
          name: 'plus',
          planPriceId: 'plan',
          provider: 'stripe',
          credits: 1200,
          amount: 999,
          currency: 'USD',
        },
      ],
    }))
    await mount()
    await act(async () => button().click())
    const plan = container.querySelector('[data-testid="reading-plan"]')
    const segments = [...(plan?.querySelectorAll('.whitespace-pre') ?? [])].map(
      (segment) => segment.textContent,
    )
    expect(segments).toHaveLength(3)
    expect(segments[0]).toMatch(/・$/)
    expect(segments[1]).toContain('1200')
    expect(segments[2]).toContain('9.99')
  })
})

describe('生成中断流后找回已有报告（事项 504）', () => {
  const COST = 10
  const OTHER = { year: 1990, month: 2, day: 3 }
  const saved = (status: 'ready' | 'generating' | 'failed', content = '') =>
    ({ status, content }) as never
  const offline = () => new TypeError('network error')
  /** 输出一段正文后断开：切后台或断网时浏览器让读取抛错 */
  const brokenStream = (id = 'r1') => {
    let pulls = 0
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'x-reading-id': id }),
      body: new ReadableStream({
        pull(controller) {
          if (pulls++ > 0) return controller.error(offline())
          controller.enqueue(
            new TextEncoder().encode('data: {"type":"text-delta","id":"t","delta":"Partial"}\n\n'),
          )
        },
      }),
    }
  }
  const cleanStream = (id: string) => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'x-reading-id': id }),
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"finish"}\n\n'))
        controller.close()
      },
    }),
  })
  const show = (input: unknown = INPUT, kind = KIND) =>
    act(async () => root.render(<ReadingUnlock kind={kind} request={{ input, share: {} }} />))
  const click = () => act(async () => button().click())
  const stream = () => container.querySelector('[data-testid="reading-stream"]')
  const alert = () => container.querySelector('[data-testid="reading-unlock"] [role="alert"]')
  const retry = () => act(async () => alert()?.querySelector('button')?.click())
  const packs = () => container.querySelectorAll('[data-testid="reading-pack"]').length
  const openLink = () => stream()?.querySelector('a[href*="/readings/r1"]')
  const outcomes = () =>
    vi
      .mocked(trackEvent)
      .mock.calls.filter(([name]) => name === 'generate_success' || name === 'generate_fail')
  const writing = () => m.readings_generating()
  const reads = () => vi.mocked(getReading).mock.calls.length
  /** 扣完积分后的余额 */
  const charged = () => {
    balance = 5
  }
  const start = async () => {
    await show()
    await click()
    charged()
  }

  beforeEach(() => {
    window.history.replaceState(null, '', '/life-path-number')
    window.sessionStorage.clear()
    vi.mocked(trackEvent).mockClear()
    vi.mocked(getReading).mockReset()
    vi.mocked(createReadingUnlock).mockReset()
    balance = 15
    vi.mocked(checkReadingOffer)
      .mockReset()
      .mockImplementation(async () => ({ ...offer(balance), credits: COST }))
    fetchMock.mockImplementation(async () => brokenStream())
  })

  it('断开时报告已写完：直接显示完整报告，只记一次成功', async () => {
    vi.mocked(getReading).mockResolvedValue(saved('ready', 'Complete report'))
    await start()
    expect(stream()?.textContent).toContain('Complete report')
    expect(openLink()?.textContent).toContain(m.readings_open_report())
    await advance(RECOVERY_LIMIT_MS)
    expect(outcomes()).toEqual([['generate_success', {}]])
    expect(reads()).toBe(1)
    expect(generated()).toBe(1)
  })

  it('还在生成：保留已收到的正文继续等，写完后显示完整报告', async () => {
    vi.mocked(getReading).mockResolvedValue(saved('generating'))
    await start()
    expect(stream()?.querySelector('[role="status"]')?.textContent).toBe(writing())
    await advance(60_000)
    expect(stream()?.textContent).toContain('Partial')
    expect(stream()?.querySelector('[role="status"]')?.textContent).toBe(writing())
    expect(stream()?.getAttribute('aria-busy')).toBe('true')
    expect(alert()).toBeNull()
    expect(outcomes()).toEqual([])
    vi.mocked(getReading).mockResolvedValue(saved('ready', 'Complete report'))
    await advance(2_000)
    expect(stream()?.textContent).toContain('Complete report')
    expect(outcomes()).toEqual([['generate_success', {}]])
  })

  it('服务端确认失败：显示现有失败提示，只记一次失败', async () => {
    vi.mocked(getReading).mockResolvedValue(saved('failed'))
    await start()
    expect(alert()?.textContent).toContain(m.readings_generate_failed())
    await advance(RECOVERY_LIMIT_MS)
    expect(outcomes()).toEqual([['generate_fail']])
  })

  it('刚恢复时几次读取失败不算定论，之后读到就显示报告', async () => {
    vi.mocked(getReading)
      .mockRejectedValueOnce(offline())
      .mockRejectedValueOnce(offline())
      .mockRejectedValueOnce(offline())
      .mockResolvedValue(saved('ready', 'Complete report'))
    await start()
    expect(stream()?.textContent).toContain('Partial')
    await advance(6_000)
    expect(stream()?.textContent).toContain('Complete report')
    expect(outcomes()).toEqual([['generate_success', {}]])
  })

  it.each([
    ['一直读不到', () => vi.mocked(getReading).mockRejectedValue(offline())],
    ['一直在生成', () => vi.mocked(getReading).mockResolvedValue(saved('generating'))],
    ['请求一直没有答复', () => vi.mocked(getReading).mockReturnValue(new Promise(() => {}))],
  ])('%s：到上限保留正文与「去报告页查看」，不当失败，两种事件都不记', async (_, mock) => {
    mock()
    await start()
    await advance(RECOVERY_LIMIT_MS - RECOVERY_READ_MS)
    expect(openLink()).toBeNull()
    await advance(RECOVERY_READ_MS * 3)
    expect(stream()?.textContent).toContain('Partial')
    expect(openLink()?.textContent).toContain(m.readings_check_report())
    const status = stream()?.querySelector('[role="status"]')
    expect(status?.textContent).toBe(m.readings_report_unconfirmed())
    expect(stream()?.textContent).not.toContain(m.readings_report_saved())
    expect(alert()).toBeNull()
    expect(outcomes()).toEqual([])
    const before = reads()
    await advance(60_000)
    expect(reads()).toBe(before)
  })

  it('页面在后台时不读取也不耗等待时间，回到前台马上读', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    vi.mocked(getReading).mockResolvedValue(saved('ready', 'Complete report'))
    await start()
    await advance(RECOVERY_LIMIT_MS * 3)
    expect(reads()).toBe(0)
    expect(stream()?.textContent).toContain('Partial')
    visibility.mockRestore()
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    expect(stream()?.textContent).toContain('Complete report')
    expect(outcomes()).toEqual([['generate_success', {}]])
  })

  it('登录回跳后自动生成时断流，找回后仍带 entry=unlock', async () => {
    window.history.replaceState(null, '', '/?unlock=tok')
    left('tok')
    balance = 100
    vi.mocked(getReading).mockResolvedValue(saved('ready', 'Complete report'))
    await show()
    await advance(0)
    expect(stream()?.textContent).toContain('Complete report')
    expect(outcomes()).toEqual([['generate_success', { entry: 'unlock' }]])
  })

  it.each([
    [
      '会话过期',
      () => redirect({ href: '/login' }),
      () => redirect({ href: '/login' }),
      () => m.account_errors_session_required(),
    ],
    [
      '换了账号（原账号的空间对新账号是 404）',
      () => notFound(),
      () => new Error(ACCOUNT_SWITCHED),
      () => m.account_errors_account_switched(),
    ],
    [
      '被封禁（读取时只表现为转登录页）',
      () => redirect({ href: '/login' }),
      () => redirect({ href: '/login?error=USER_BANNED' }),
      () => m.account_errors_user_banned(),
    ],
  ])('等待中%s：立即提示原因，不继续等', async (_, readError, checkError, text) => {
    vi.mocked(getReading).mockResolvedValue(saved('generating'))
    await start()
    vi.mocked(getReading).mockRejectedValue(readError())
    vi.mocked(checkReadingOffer).mockRejectedValue(checkError())
    await advance(2_000)
    expect(alert()?.textContent).toBe(text())
    expect(alert()?.querySelector('button')).toBeNull()
    const before = reads()
    await advance(RECOVERY_LIMIT_MS)
    expect(reads()).toBe(before)
    expect(outcomes()).toEqual([])
  })

  /** 流带错误帧结束、又读不到状态：页面按失败显示，但报告可能已写完（扣完剩 5 分） */
  const failedOnPage = async () => {
    fetchMock.mockImplementationOnce(async () => ({
      ...cleanStream('r1'),
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"type":"error"}\n\n'))
          controller.close()
        },
      }),
    }))
    vi.mocked(getReading).mockRejectedValueOnce(offline())
    await start()
    expect(alert()?.textContent).toContain(m.readings_generate_failed())
    expect(outcomes()).toEqual([['generate_fail']])
  }

  it('扣完剩 5 分点重试：打开已有报告，不出积分包、不再生成，也不重复记事件', async () => {
    await failedOnPage()
    vi.mocked(getReading).mockResolvedValue(saved('ready', 'Complete report'))
    await retry()
    expect(stream()?.textContent).toContain('Complete report')
    expect(packs()).toBe(0)
    expect(generated()).toBe(1)
    expect(outcomes()).toHaveLength(1)
  })

  it('点重试时还在生成：继续等，写完后显示', async () => {
    await failedOnPage()
    vi.mocked(getReading).mockResolvedValue(saved('generating', 'Partial saved'))
    await retry()
    expect(stream()?.textContent).toContain('Partial saved')
    vi.mocked(getReading).mockResolvedValue(saved('ready', 'Complete report'))
    await advance(2_000)
    expect(stream()?.textContent).toContain('Complete report')
    expect(generated()).toBe(1)
    expect(packs()).toBe(0)
  })

  it('点重试时读不到状态：给可重试的提示，不显示积分包、不再生成', async () => {
    await failedOnPage()
    vi.mocked(getReading).mockRejectedValue(offline())
    await retry()
    expect(alert()?.textContent).toContain(m.readings_unlock_status_unknown())
    expect(alert()?.querySelector('button')).not.toBeNull()
    expect(packs()).toBe(0)
    expect(generated()).toBe(1)
  })

  it.each([
    ['已失败', () => vi.mocked(getReading).mockResolvedValue(saved('failed'))],
    ['不存在', () => vi.mocked(getReading).mockRejectedValue(notFound())],
  ])('点重试时确认报告%s：恢复原来的余额判断，够付就重新生成', async (_, mock) => {
    await failedOnPage()
    mock()
    await retry()
    expect(packs()).toBe(1)
    expect(generated()).toBe(1)

    // 换一次挂载，余额够付
    act(() => root.unmount())
    root = createRoot(container)
    vi.mocked(trackEvent).mockClear()
    vi.mocked(getReading).mockReset()
    balance = 15
    await failedOnPage()
    balance = 15
    mock()
    fetchMock.mockImplementationOnce(async () => cleanStream('r2'))
    await retry()
    expect(generated()).toBe(3)
    expect(packs()).toBe(0)
  })

  it('等待中换了输入：旧报告不再改界面、不记事件，点生成是新的一份', async () => {
    vi.mocked(getReading).mockResolvedValue(saved('generating'))
    await start()
    await show(OTHER)
    expect(stream()).toBeNull()
    vi.mocked(getReading).mockResolvedValue(saved('ready', 'Old report'))
    await advance(10_000)
    expect(stream()).toBeNull()
    expect(outcomes()).toEqual([])

    balance = 15
    vi.mocked(getReading).mockImplementation(async (args) =>
      saved('ready', (args as { data: { id: string } }).data.id === 'r2' ? 'Second body' : 'Old'),
    )
    fetchMock.mockImplementationOnce(async () => cleanStream('r2'))
    await click()
    expect(generated()).toBe(2)
    expect(JSON.parse(fetchMock.mock.calls[1]?.[1]?.body).input).toEqual(OTHER)
    expect(stream()?.textContent).toContain('Second body')
  })

  it('断开前已换了输入：不等旧报告，可以为新输入生成', async () => {
    let drop = () => {}
    fetchMock.mockImplementationOnce(async () => ({
      ...brokenStream(),
      body: new ReadableStream({
        start(controller) {
          drop = () => controller.error(offline())
        },
      }),
    }))
    await start()
    await show(OTHER)
    await act(async () => drop())
    expect(stream()).toBeNull()
    expect(button().disabled).toBe(false)
    expect(reads()).toBe(0)
    expect(outcomes()).toEqual([])
  })

  it.each([
    ['生日', () => show(OTHER)],
    [
      '界面语言',
      () => {
        locale = 'es'
        return show()
      },
    ],
    ['详批类型', () => show(INPUT, 'natal-full')],
  ])('失败后换了%s再点：不打开旧报告', async (_, change) => {
    await failedOnPage()
    const before = reads()
    await change()
    await click()
    expect(reads()).toBe(before)
    expect(packs()).toBe(1)
  })

  it('离开页面后不再读取、不记事件', async () => {
    vi.mocked(getReading).mockResolvedValue(saved('generating'))
    await start()
    const before = reads()
    act(() => root.unmount())
    vi.mocked(getReading).mockResolvedValue(saved('ready', 'Complete report'))
    await advance(RECOVERY_LIMIT_MS)
    expect(reads()).toBe(before)
    expect(outcomes()).toEqual([])
    root = createRoot(container)
  })

  const empty = () => act(async () => root.render(<ReadingUnlock kind={KIND} request={null} />))
  /** 由用例决定何时答复的请求 */
  const deferred = () => {
    let resolve = (_value: unknown) => {}
    let reject = (_error: unknown) => {}
    const promise = new Promise((done, fail) => {
      resolve = done
      reject = fail
    })
    return { promise: promise as never, resolve, reject }
  }
  const signalOf = (call: unknown[] | undefined) =>
    (call?.[0] as { signal?: AbortSignal } | undefined)?.signal
  const checks = () => vi.mocked(checkReadingOffer).mock.calls.length

  it('A → 重新计算（空）→ B：A 在中间写完也不显示、不记成功', async () => {
    const late = deferred()
    vi.mocked(getReading).mockReturnValue(late.promise)
    await start()
    await empty()
    expect(signalOf(vi.mocked(getReading).mock.calls[0])?.aborted).toBe(true)
    await act(async () => late.resolve({ status: 'ready', content: 'Old body' }))
    await show(OTHER)
    await advance(RECOVERY_LIMIT_MS)
    expect(stream()).toBeNull()
    expect(container.textContent).not.toContain('Old body')
    expect(button().disabled).toBe(false)
    expect(outcomes()).toEqual([])
    expect(reads()).toBe(1)
  })

  it('重新计算期间断流：不开始找回旧报告', async () => {
    let drop = () => {}
    fetchMock.mockImplementationOnce(async () => ({
      ...brokenStream(),
      body: new ReadableStream({
        start(controller) {
          drop = () => controller.error(offline())
        },
      }),
    }))
    await start()
    await empty()
    await act(async () => drop())
    await show(OTHER)
    expect(reads()).toBe(0)
    expect(button().disabled).toBe(false)
  })

  const changes = [
    [
      '变空再换输入',
      async () => {
        await empty()
        await show(OTHER)
      },
    ],
    ['直接换输入', () => show(OTHER)],
    [
      '换语言',
      () => {
        locale = 'es'
        return show()
      },
    ],
    [
      '离开页面',
      async () => {
        act(() => root.unmount())
        await act(async () => {})
        root = createRoot(container)
      },
    ],
  ] as const

  it.each(changes)('首次点解锁、等余额期间%s：不为旧输入生成', async (_, change) => {
    await show()
    const late = deferred()
    vi.mocked(checkReadingOffer).mockReturnValueOnce(late.promise)
    await click()
    await change()
    await act(async () => late.resolve({ ...offer(100), credits: COST }))
    expect(generated()).toBe(0)
    expect(packs()).toBe(0)
  })

  it.each(changes)('确认失败后重试、等余额期间%s：不为旧输入再生成', async (_, change) => {
    await failedOnPage()
    vi.mocked(getReading).mockResolvedValue(saved('failed'))
    const late = deferred()
    vi.mocked(checkReadingOffer).mockReturnValueOnce(late.promise)
    await retry()
    await change()
    await act(async () => late.resolve({ ...offer(100), credits: COST }))
    expect(generated()).toBe(1)
    expect(packs()).toBe(0)
  })

  it('未登录点解锁、等会话核对期间换输入：不带旧输入去登录', async () => {
    vi.mocked(getReadingOffer).mockResolvedValueOnce({ ...offer(0), viewer: null })
    const late = deferred()
    vi.mocked(checkGuestUnlock).mockReturnValueOnce(late.promise)
    await show()
    await click()
    await show(OTHER)
    await act(async () => late.resolve({ status: 'guest' }))
    expect(createReadingUnlock).not.toHaveBeenCalled()
    expect(button().disabled).toBe(false)
  })

  it('连续超时：上一次读取先取消，同一时刻最多一个有效读取', async () => {
    vi.mocked(getReading).mockReturnValue(new Promise(() => {}))
    await start()
    for (let second = 0; second < RECOVERY_LIMIT_MS / 1_000; second++) {
      const active = vi.mocked(getReading).mock.calls.filter((call) => !signalOf(call)?.aborted)
      expect(active.length).toBeLessThanOrEqual(1)
      await advance(1_000)
    }
    expect(reads()).toBe(RECOVERY_LIMIT_MS / (RECOVERY_READ_MS + 2_000))
    expect(vi.mocked(getReading).mock.calls.every((call) => signalOf(call)?.aborted)).toBe(true)
    expect(openLink()).not.toBeNull()
  })

  it.each([
    ['超时', () => advance(RECOVERY_READ_MS)],
    ['换输入', () => show(OTHER)],
  ])('%s后迟到的 404 不追加账号核对', async (_, cancel) => {
    const late = deferred()
    vi.mocked(getReading).mockReturnValueOnce(late.promise)
    vi.mocked(getReading).mockResolvedValue(saved('generating'))
    await start()
    await cancel()
    const before = checks()
    await act(async () => late.reject(notFound()))
    expect(checks()).toBe(before)
  })

  it('换输入时取消进行中的账号核对', async () => {
    vi.mocked(getReading).mockRejectedValue(notFound())
    await show()
    await click()
    // 点解锁时的余额核对已答复；断流后的账号核对一直没有答复
    act(() => root.unmount())
    root = createRoot(container)
    vi.mocked(checkReadingOffer).mockClear()
    await show()
    vi.mocked(checkReadingOffer)
      .mockResolvedValueOnce({ ...offer(15), credits: COST })
      .mockReturnValueOnce(new Promise(() => {}))
    await click()
    const signal = signalOf(vi.mocked(checkReadingOffer).mock.calls.at(-1))
    expect(signal?.aborted).toBe(false)
    await show(OTHER)
    expect(signal?.aborted).toBe(true)
  })

  it('页面在后台时离开：移除可见性监听，不留计时器', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const listeners = new Set<unknown>()
    const add = vi.spyOn(document, 'addEventListener')
    const remove = vi.spyOn(document, 'removeEventListener')
    await start()
    for (const [type, listener] of add.mock.calls)
      if (type === 'visibilitychange') listeners.add(listener)
    expect(listeners.size).toBe(1)
    act(() => root.unmount())
    await act(async () => {})
    for (const [type, listener] of remove.mock.calls)
      if (type === 'visibilitychange') listeners.delete(listener)
    expect(listeners.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    add.mockRestore()
    remove.mockRestore()
    visibility.mockRestore()
    root = createRoot(container)
  })

  it('中途切后台：只扣前台时间，到上限后不再多读', async () => {
    vi.mocked(getReading).mockResolvedValue(saved('generating'))
    await start()
    await advance(60_000)
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    const hidden = reads()
    await advance(600_000)
    expect(reads()).toBe(hidden)
    visibility.mockRestore()
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    await advance(59_000)
    expect(openLink()).toBeNull()
    const before = reads()
    await advance(1_000)
    expect(openLink()).not.toBeNull()
    expect(reads()).toBe(before)
  })

  it.each([
    ['登录后', '/?unlock=tok', { entry: 'unlock' }],
    ['付款后', '/?unlock=tok&checkout=success', {}],
  ])('%s回来时输入还没恢复就断流：照常找回；恢复出同一份输入后继续等', async (_, url, props) => {
    window.history.replaceState(null, '', url)
    left('tok')
    balance = 100
    vi.mocked(getReading).mockResolvedValue(saved('generating'))
    await empty()
    await advance(4_000)
    expect(stream()?.textContent).toContain('Partial')
    await show()
    vi.mocked(getReading).mockResolvedValue(saved('ready', 'Complete report'))
    await advance(2_000)
    expect(stream()?.textContent).toContain('Complete report')
    expect(outcomes()).toEqual([['generate_success', props]])
  })

  it('开发模式重复挂载不打断回跳后的自动生成', async () => {
    window.history.replaceState(null, '', '/?unlock=tok')
    left('tok')
    balance = 100
    vi.mocked(getReading).mockResolvedValue(saved('ready', 'Complete report'))
    await act(async () =>
      root.render(
        <StrictMode>
          <ReadingUnlock kind={KIND} request={null} />
        </StrictMode>,
      ),
    )
    await advance(0)
    expect(stream()?.textContent).toContain('Complete report')
  })

  it('付款回跳还没读到余额就改算别的输入：不生成旧的，新输入照常有解锁卡', async () => {
    window.history.replaceState(null, '', '/?unlock=tok&checkout=success')
    left('tok', 'user-a')
    const late = deferred()
    vi.mocked(checkReadingOffer).mockReturnValueOnce(late.promise)
    await show()
    await show(OTHER)
    await act(async () => late.resolve({ ...offer(100), credits: COST }))
    await advance(10_000)
    expect(generated()).toBe(0)
    expect(button().disabled).toBe(false)
  })

  it('付款回跳等到账期间改算别的输入：到账后不为旧输入生成', async () => {
    window.history.replaceState(null, '', '/?unlock=tok&checkout=success')
    left('tok')
    balance = 0
    await show()
    await advance(2_000)
    await empty()
    await show(OTHER)
    balance = 100
    await advance(10_000)
    expect(generated()).toBe(0)
    expect(button().disabled).toBe(false)
  })

  /** 由用例决定何时输出、结束或断开的正常流 */
  const heldStream = (id = 'r1') => {
    let stream: ReadableStreamDefaultController<Uint8Array>
    const send = (data: string) =>
      act(async () => stream.enqueue(new TextEncoder().encode(`data: ${data}\n\n`)))
    return {
      response: {
        ...cleanStream(id),
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller
          },
        }),
      },
      text: (delta: string) => send(JSON.stringify({ type: 'text-delta', id: 't', delta })),
      finish: async (type: 'finish' | 'error' = 'finish') => {
        await send(JSON.stringify({ type }))
        await act(async () => stream.close())
      },
      drop: () => act(async () => stream.error(offline())),
    }
  }
  /** 按报告编号答复保存状态 */
  const library = (reports: Record<string, 'ready' | 'generating' | 'failed'>) =>
    vi.mocked(getReading).mockImplementation(async (args) => {
      const { id } = (args as { data: { id: string } }).data
      return saved(reports[id] ?? 'generating', `Saved ${id}`)
    })
  /** A 已提交、正文正在输出 */
  const startHeld = async () => {
    const a = heldStream('r1')
    fetchMock.mockImplementationOnce(async () => a.response)
    await start()
    await a.text('Body A')
    expect(stream()?.textContent).toContain('Body A')
    return a
  }
  const toOther = async () => {
    await empty()
    await show(OTHER)
  }
  /** 当前输入的解锁卡是干净可点的，没有别的输入的任何痕迹 */
  const expectFresh = () => {
    expect(stream()).toBeNull()
    expect(alert()).toBeNull()
    expect(packs()).toBe(0)
    expect(button().disabled).toBe(false)
  }

  describe('已提交的生成只改自己那份输入的界面', () => {
    it.each([
      ['写完', { r1: 'ready' }, 'finish', [['generate_success', {}]]],
      ['生成失败', { r1: 'failed' }, 'error', [['generate_fail']]],
    ] as const)(
      'A 输出中改算 B：B 马上可点，A 晚些%s也不改 B，只记一次',
      async (_, reports, end, events) => {
        const a = await startHeld()
        await toOther()
        expectFresh()
        await a.text('more')
        expectFresh()
        library(reports)
        await a.finish(end)
        expectFresh()
        await advance(RECOVERY_LIMIT_MS)
        expectFresh()
        expect(outcomes()).toEqual(events)
        // 改回 A：不看余额、不再生成
        await show()
        expect(packs()).toBe(0)
        if (end === 'finish') expect(stream()?.textContent).toContain('Saved r1')
        else expect(alert()?.textContent).toContain(m.readings_generate_failed())
        expect(generated()).toBe(1)
      },
    )

    it('A 晚断流：B 不变也不查询；改回 A 剩 5 分点解锁打开原报告', async () => {
      const a = await startHeld()
      await toOther()
      await a.drop()
      await advance(RECOVERY_LIMIT_MS)
      expectFresh()
      expect(reads()).toBe(0)
      expect(outcomes()).toEqual([])
      library({ r1: 'ready' })
      await show()
      await click()
      expect(stream()?.textContent).toContain('Saved r1')
      expect(packs()).toBe(0)
      expect(generated()).toBe(1)
      expect(outcomes()).toEqual([['generate_success', {}]])
    })

    it('A 仍在输出时改回来：接着显示，不再生成', async () => {
      const a = await startHeld()
      await toOther()
      await a.text(' and more')
      await show()
      expect(stream()?.textContent).toContain('Body A and more')
      expect(button()).toBeNull()
      library({ r1: 'ready' })
      await a.finish()
      expect(stream()?.textContent).toContain('Saved r1')
      expect(generated()).toBe(1)
      expect(outcomes()).toHaveLength(1)
    })

    it.each(['finish', 'error', 'drop'] as const)(
      'B 也在生成时 A 晚些 %s：B 的正文和完成都不受影响',
      async (end) => {
        const a = await startHeld()
        await toOther()
        balance = 15
        const b = heldStream('r2')
        fetchMock.mockImplementationOnce(async () => b.response)
        await click()
        await b.text('Body B')
        library({ r1: end === 'error' ? 'failed' : 'ready', r2: 'ready' })
        if (end === 'drop') await a.drop()
        else await a.finish(end)
        expect(stream()?.textContent).toContain('Body B')
        expect(stream()?.getAttribute('aria-busy')).toBe('true')
        expect(stream()?.textContent).not.toContain('r1')
        await b.finish()
        expect(stream()?.textContent).toContain('Saved r2')
        expect(generated()).toBe(2)
      },
    )

    it('B 生成中改回 A 再回 B：各自显示各自的进度，都不重复生成', async () => {
      const a = await startHeld()
      await toOther()
      balance = 15
      const b = heldStream('r2')
      fetchMock.mockImplementationOnce(async () => b.response)
      await click()
      await b.text('Body B')
      await show()
      expect(stream()?.textContent).toContain('Body A')
      await b.text(' continued')
      expect(stream()?.textContent).not.toContain('Body B')
      library({ r1: 'ready', r2: 'ready' })
      await a.finish()
      expect(stream()?.textContent).toContain('Saved r1')
      await show(OTHER)
      expect(stream()?.textContent).toContain('Body B continued')
      await b.finish()
      expect(stream()?.textContent).toContain('Saved r2')
      expect(generated()).toBe(2)
      expect(outcomes()).toHaveLength(2)
    })

    const failure = (status: number, code?: string) => ({
      ok: false,
      status,
      headers: new Headers(),
      json: async () => ({ error: { code } }),
      body: null,
    })
    it.each([
      ['402', () => failure(402), () => expect(packs()).toBe(1)],
      [
        '401',
        () => failure(401),
        () => expect(alert()?.textContent).toBe(m.account_errors_session_required()),
      ],
      [
        '409 换号',
        () => failure(409, ACCOUNT_SWITCHED),
        () => expect(alert()?.textContent).toBe(m.account_errors_account_switched()),
      ],
      [
        '403 封禁',
        () => failure(403, 'USER_BANNED'),
        () => expect(alert()?.textContent).toBe(m.account_errors_user_banned()),
      ],
      [
        '500',
        () => failure(500),
        () => expect(alert()?.textContent).toContain(m.readings_unlock_error()),
      ],
      ['断网', () => null, () => expect(alert()?.textContent).toContain(m.readings_unlock_error())],
    ])(
      'A 等响应头时改算 B，之后返回 %s：只写在 A，B 不变也不去别的页面',
      async (_, respond, onA) => {
        const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
        const late = deferred()
        fetchMock.mockReturnValueOnce(late.promise)
        await start()
        await toOther()
        expectFresh()
        const response = respond()
        await act(async () => (response ? late.resolve(response) : late.reject(offline())))
        expectFresh()
        expect(createReadingUnlock).not.toHaveBeenCalled()
        expect(assign).not.toHaveBeenCalled()
        await show()
        onA()
        assign.mockRestore()
      },
    )

    it('A 等响应头时改算 B，服务端说已有报告：不带走页面，改回 A 点解锁才打开', async () => {
      const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
      const late = deferred()
      fetchMock.mockReturnValueOnce(late.promise)
      await start()
      await toOther()
      await act(async () =>
        late.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          body: new ReadableStream(),
          json: async () => ({ reading: { id: 'r1' } }),
        }),
      )
      expectFresh()
      expect(assign).not.toHaveBeenCalled()
      library({ r1: 'ready' })
      await show()
      await click()
      expect(stream()?.textContent).toContain('Saved r1')
      expect(generated()).toBe(1)
      expect(outcomes()).toEqual([])
      assign.mockRestore()
    })
  })

  describe('付款回来首个报价没读到，又换了输入', () => {
    const back = async () => {
      window.history.replaceState(null, '', '/?unlock=tok&checkout=success')
      left('tok', 'user-a')
      balance = 100
      vi.mocked(getReadingOffer).mockClear()
      const late = deferred()
      vi.mocked(checkReadingOffer).mockReturnValueOnce(late.promise)
      await empty()
      await show(OTHER)
      return late
    }

    it.each([
      ['断网', (late: ReturnType<typeof deferred>) => act(async () => late.reject(offline()))],
      ['一直没有答复', () => advance(15_000)],
    ])('%s：B 显示可重试提示，重试读带账号的报价，不为 A 生成', async (_, fail) => {
      await fail(await back())
      expect(alert()?.textContent).toContain(m.readings_unlock_balance_unknown())
      vi.mocked(checkReadingOffer).mockClear()
      await retry()
      expect(checkReadingOffer).toHaveBeenCalledTimes(1)
      expect(vi.mocked(checkReadingOffer).mock.calls[0]?.[0]).toMatchObject({
        data: { accountUserId: 'user-a' },
      })
      expectFresh()
      await advance(10_000)
      expect(generated()).toBe(0)
      expect(getReadingOffer).not.toHaveBeenCalled()
      // 改回付过款的 A：不再让人付一次
      await show()
      expect(container.textContent).toContain(m.readings_unlock_payment_pending())
      expect(packs()).toBe(0)
    })

    it('重试仍失败：提示还在，可以再试', async () => {
      const late = await back()
      await act(async () => late.reject(offline()))
      vi.mocked(checkReadingOffer).mockRejectedValueOnce(offline())
      await retry()
      expect(alert()?.querySelector('button')).not.toBeNull()
      await retry()
      expectFresh()
    })

    it.each([
      ['会话过期', () => redirect({ href: '/login' }), () => m.account_errors_session_required()],
      ['换了账号', () => new Error(ACCOUNT_SWITCHED), () => m.account_errors_account_switched()],
      [
        '被封禁',
        () => redirect({ href: '/login?error=USER_BANNED' }),
        () => m.account_errors_user_banned(),
      ],
    ])('%s：B 显示原因，不生成、不读公开报价', async (_, error, text) => {
      const late = await back()
      await act(async () => late.reject(error()))
      expect(alert()?.textContent).toBe(text())
      expect(alert()?.querySelector('button')).toBeNull()
      await advance(60_000)
      expect(generated()).toBe(0)
      expect(getReadingOffer).not.toHaveBeenCalled()
    })

    it('没换输入时断网同样可以重试', async () => {
      window.history.replaceState(null, '', '/?unlock=tok&checkout=success')
      left('tok', 'user-a')
      vi.mocked(checkReadingOffer).mockRejectedValueOnce(offline())
      await show()
      expect(alert()?.textContent).toContain(m.readings_unlock_balance_unknown())
      await retry()
      expect(container.textContent).toContain(m.readings_unlock_payment_pending())
      expect(button().disabled).toBe(false)
    })

    it('换了界面语言：按新语言读带账号的报价，旧语言的迟到答复不写入', async () => {
      const late = await back()
      vi.mocked(checkReadingOffer).mockClear()
      locale = 'es'
      await show(OTHER)
      expect(vi.mocked(checkReadingOffer).mock.calls[0]?.[0]).toMatchObject({
        data: { accountUserId: 'user-a', locale: 'es' },
      })
      expectFresh()
      await act(async () => late.reject(offline()))
      expectFresh()
      expect(getReadingOffer).not.toHaveBeenCalled()
      expect(generated()).toBe(0)
    })
  })
})
