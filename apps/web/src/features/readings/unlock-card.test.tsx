// @vitest-environment happy-dom

import { redirect } from '@tanstack/react-router'
import { ACCOUNT_SWITCHED, ACCOUNT_USER_HEADER } from '@xuanxue/auth/account-user'
import { act, useCallback } from 'react'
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
    creditsPending,
    subscribed: false,
    signupBonusReason: bonusReason,
  },
})
let creditsPending = false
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
  creditsPending = false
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

describe('刚登录、积分还在到账', () => {
  const purchase = () =>
    container.querySelectorAll('[data-testid="reading-pack"], [data-testid="reading-plan"]').length
  beforeEach(() => {
    creditsPending = true
    vi.mocked(getReadingOffer).mockClear()
    vi.mocked(trackEvent).mockClear()
    window.history.replaceState(null, '', '/?unlock=tok')
  })

  it('登录回跳：先等到账，不出现购买入口；到账后自动生成', async () => {
    await mount()
    await advance(4_000)
    expect(button().textContent).toBe(m.billing_signup_wait())
    expect(button().disabled).toBe(true)
    expect(purchase()).toBe(0)
    expect(generated()).toBe(0)
    balance = 100
    creditsPending = false
    await advance(2_000)
    expect(generated()).toBe(1)
    expect(trackEvent).not.toHaveBeenCalledWith('paywall_view')
  })

  it('确定没发成时停止等待，按真实余额显示积分包', async () => {
    await mount()
    await advance(2_000)
    creditsPending = false
    await advance(2_000)
    expect(purchase()).toBeGreaterThan(0)
    const reads = vi.mocked(getReadingOffer).mock.calls.length
    await advance(60_000)
    expect(vi.mocked(getReadingOffer).mock.calls.length).toBe(reads)
  })

  it('一直没到账：读到次数上限后按当时的余额显示，不停在等待', async () => {
    await mount()
    const reads = vi.mocked(getReadingOffer).mock.calls.length
    await advance(29_000)
    expect(purchase()).toBe(0)
    await advance(1_000)
    expect(purchase()).toBeGreaterThan(0)
    await advance(60_000)
    expect(vi.mocked(getReadingOffer).mock.calls.length - reads).toBe(15)
  })

  it('已登录打开结果页再点解锁：同样先等到账，单次读取失败不中断', async () => {
    window.sessionStorage.clear()
    window.history.replaceState(null, '', '/')
    await mount()
    expect(button().disabled).toBe(false)
    expect(purchase()).toBe(0)
    await act(async () => button().click())
    expect(button().textContent).toBe(m.billing_signup_wait())
    vi.mocked(checkReadingOffer).mockRejectedValueOnce(new Error('offline'))
    await advance(2_000)
    expect(purchase()).toBe(0)
    balance = 100
    creditsPending = false
    await advance(2_000)
    expect(generated()).toBe(1)
  })

  it('取消付款回来时：到账后回到可以解锁，不停在积分包，也不自动生成', async () => {
    window.history.replaceState(null, '', '/?unlock=tok&checkout=canceled')
    await mount()
    await advance(0)
    expect(purchase()).toBe(0)
    balance = 100
    creditsPending = false
    await advance(2_000)
    expect(purchase()).toBe(0)
    expect(button().disabled).toBe(false)
    expect(generated()).toBe(0)
  })

  it('生成时因积分还没到账被拒：等到账后只再生成一次', async () => {
    window.sessionStorage.clear()
    window.history.replaceState(null, '', '/')
    balance = 100
    fetchMock.mockImplementation(async () => {
      balance = 0
      return { ok: false, status: 402, body: null }
    })
    await mount()
    await act(async () => button().click())
    await advance(0)
    expect(generated()).toBe(1)
    expect(purchase()).toBe(0)
    balance = 100
    await advance(2_000)
    expect(generated()).toBe(2)
    await advance(60_000)
    expect(generated()).toBe(2)
    expect(purchase()).toBeGreaterThan(0)
  })

  it('没有可购买的积分包时，还在到账的卡片照常显示', async () => {
    window.sessionStorage.clear()
    window.history.replaceState(null, '', '/')
    vi.mocked(getReadingOffer).mockImplementation(async () => ({ ...offer(balance), packs: [] }))
    await mount()
    expect(button().disabled).toBe(false)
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
        creditsPending: false,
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
