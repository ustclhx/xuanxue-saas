// @vitest-environment happy-dom

import { annualOutlook, computeChart, monthlyOutlook } from '@xuanxue/bazi'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '../../../paraglide/messages.js'
import { testLocale } from '../../i18n/test-locales.ts'
import { getAnnualUnlockKind } from '../../readings/annual-unlock.functions.ts'
import {
  getReadingOffer,
  openReadingUnlock,
  type ReadingOffer,
} from '../../readings/readings.functions.ts'
import { checkGuestUnlock, checkReadingOffer } from '../../readings/unlock-check.functions.ts'
import { SiteContext } from '../../site/context.tsx'
import { saveRecord } from '../../tools/unlock-records.ts'
import { endUnlockReturn } from '../../tools/unlock-return.ts'
import { getViewerSpaces } from '../../workspace/viewer.functions.ts'
import { resetViewer } from '../../workspace/viewer-store.ts'
import { COPY } from './copy/zh-Hant.ts'
import { pickKeyMonth } from './key-month.ts'
import { YearlyToolPage } from './page.tsx'

// annual-report-2027 3.5 审查 r2：带令牌的登录 / 支付回跳，解锁卡类型固定为令牌里的类型直到离开页面；
// 付款确认超时、登录续接失败、服务端判定晚到都不换卡（换卡会重新开放结账或生成第二种详批）。

vi.mock('../../../paraglide/runtime.js', async (original) => {
  const actual = await original<typeof import('../../../paraglide/runtime.js')>()
  return { ...actual, getLocale: () => 'zh-Hant' }
})
vi.mock('../../readings/readings.functions.ts', () => ({
  createReadingUnlock: vi.fn(),
  getReading: vi.fn(),
  getReadingOffer: vi.fn(),
  openReadingUnlock: vi.fn(),
}))
vi.mock('../../readings/unlock-check.functions.ts', () => ({
  checkGuestUnlock: vi.fn(),
  checkReadingOffer: vi.fn(),
}))
vi.mock('../../workspace/viewer.functions.ts', () => ({ getViewerSpaces: vi.fn() }))
vi.mock('../../readings/annual-unlock.functions.ts', () => ({ getAnnualUnlockKind: vi.fn() }))
vi.mock('../../billing/customer.functions.ts', () => ({ checkoutCustomer: vi.fn() }))
vi.mock('../../analytics/track.ts', () => ({ trackEvent: vi.fn(), trackProductEvent: vi.fn() }))
vi.mock('../../ai/ask-ai-entry.tsx', () => ({ AskAiEntry: () => null }))
vi.mock('../../profiles/profile-bar.tsx', () => ({ ProfileBar: () => null }))
vi.mock('../../tools/bazi/common.tsx', async (original) => {
  const actual = await original<typeof import('../../tools/bazi/common.tsx')>()
  return { ...actual, usePrefetch: () => {} }
})
const birth = {
  calendar: 'solar',
  year: 1990,
  month: 5,
  day: 15,
  time: { hour: 10, minute: 30 },
  gender: 'male',
  location: { city: 'taipei' },
  trueSolarTime: false,
} as const
vi.mock('../../tools/bazi/use-birth-tool.ts', async (original) => {
  const actual = await original<typeof import('../../tools/bazi/use-birth-tool.ts')>()
  const { defaultBirthValues } = await import('../../tools/bazi/birth-form-state.ts')
  return {
    ...actual,
    useBirthTool: ({ locale }: { locale: string }) => {
      const values = {
        ...defaultBirthValues(locale),
        year: '1990',
        month: '5',
        day: '15',
        time: '10:30',
        gender: 'male' as const,
      }
      const chart = computeChart(birth, { referenceYear: 2026 })
      return {
        values,
        submitted: values,
        formKey: 0,
        state: {
          status: 'done',
          result: {
            chart,
            outlook: annualOutlook(chart, { startYear: 2027, years: 1 }),
            ziwei: null,
            keyMonth: pickKeyMonth(monthlyOutlook(chart, 2027).months),
          },
        },
        issues: [],
        fill: () => {},
        onChange: () => {},
        onSubmit: () => {},
      }
    },
  }
})

const INPUT = { year: 1990 }
function token(kind: string) {
  const body = btoa(JSON.stringify({ v: 1, kind, share: {}, returnTo: '/yearly', exp: 1 }))
  return `${body.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}.sig`
}
const offer = (kind: string, balance: number): ReadingOffer =>
  ({
    available: true,
    comingSoon: false,
    chatAvailable: false,
    credits: 10,
    freeBonus: 0,
    sections: ['Section one'],
    sample: 'sample',
    packs: [{ planPriceId: 'p', provider: 'paypal', credits: 10, amount: 199, currency: 'USD' }],
    plans: [],
    viewer: {
      userId: 'user-a',
      slug: 'me',
      balance,
      creditsPending: false,
      subscribed: false,
      signupBonusReason: null,
    },
    kind,
  }) as ReadingOffer

let container: HTMLDivElement
let root: Root
const fetchMock = vi.fn()
const offerKinds = () =>
  new Set(
    vi
      .mocked(getReadingOffer)
      .mock.calls.map(([arg]) => (arg as { data: { kind: string } }).data.kind),
  )

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset().mockResolvedValue({ ok: false, status: 500, body: null })
  resetViewer()
  vi.mocked(getViewerSpaces)
    .mockReset()
    .mockResolvedValue({ signedIn: false, name: '', spaces: [] })
  vi.mocked(checkGuestUnlock).mockReset().mockResolvedValue({ status: 'guest' })
  vi.mocked(getReadingOffer).mockReset()
  vi.mocked(getReadingOffer).mockImplementation(async ({ data }: { data: { kind: string } }) =>
    offer(data.kind, 0),
  )
  vi.mocked(checkReadingOffer)
    .mockReset()
    .mockImplementation(async ({ data }: { data: { kind: string } }) => offer(data.kind, 0))
  vi.mocked(openReadingUnlock)
    .mockReset()
    .mockResolvedValue({ kind: 'annual-east' } as never)
  // 后台已关闭年度详批：普通访问会判为终身详批；回跳页不应采用
  vi.mocked(getAnnualUnlockKind).mockReset().mockResolvedValue({ kind: 'bazi-full' })
  endUnlockReturn()
  saveRecord({
    target: 'reading',
    kind: 'annual-east',
    token: token('annual-east'),
    userId: null,
    share: {},
    input: INPUT,
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const mount = () =>
  act(async () =>
    root.render(
      <SiteContext value="east">
        <YearlyToolPage locale="zh-Hant" copy={COPY} />
      </SiteContext>,
    ),
  )
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const button = () =>
  container.querySelector('[data-testid="reading-unlock-button"]') as HTMLButtonElement | null

describe('流年页回跳：解锁卡类型固定为令牌类型', () => {
  it('付款确认超时：一直是年度详批，不换卡、不重新显示积分包，也不读服务端判定', async () => {
    window.history.replaceState(null, '', `/?unlock=${token('annual-east')}&checkout=success`)
    await mount()
    await advance(300_000)
    expect(button()?.textContent).toBe(m.readings_unlock_payment_pending())
    await advance(60_000)
    expect(button()?.textContent).toBe(m.readings_unlock_payment_pending())
    expect(container.querySelector('[data-testid="reading-pack"]')).toBeNull()
    expect(offerKinds()).toEqual(new Set(['annual-east']))
    expect(getAnnualUnlockKind).not.toHaveBeenCalled()
  })

  it('登录续接失败后服务端判定晚到：卡片不卸载、不换成终身详批，不会生成第二种详批', async () => {
    let resolveVerdict: (value: { kind: 'bazi-full' }) => void = () => {}
    vi.mocked(getAnnualUnlockKind).mockReturnValue(
      new Promise((resolve) => {
        resolveVerdict = resolve
      }),
    )
    vi.mocked(openReadingUnlock).mockRejectedValueOnce(new Error('offline'))
    window.history.replaceState(null, '', `/?unlock=${token('annual-east')}`)
    await mount()
    await advance(0)
    const card = container.querySelector('[data-testid="reading-unlock"]')
    expect(card).not.toBeNull()
    resolveVerdict({ kind: 'bazi-full' })
    await advance(1_000)
    expect(container.querySelector('[data-testid="reading-unlock"]')).toBe(card)
    expect(offerKinds()).toEqual(new Set(['annual-east']))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('普通访问（没有令牌）按服务端判定挂卡', async () => {
    window.history.replaceState(null, '', '/')
    window.sessionStorage.clear()
    await mount()
    await advance(0)
    expect(getAnnualUnlockKind).toHaveBeenCalledTimes(1)
    expect(offerKinds()).toEqual(new Set(['bazi-full']))
  })

  it('访客打开流年页，年度判定期间在另一标签页登录 B 后卡片延迟挂载：绝不锁存 B 或发 /api/readings', async () => {
    window.history.replaceState(null, '', '/')
    window.sessionStorage.clear()
    let resolveKind: (value: { kind: 'annual-east' }) => void = () => {}
    vi.mocked(getAnnualUnlockKind).mockReturnValue(
      new Promise((resolve) => {
        resolveKind = resolve
      }),
    )
    vi.mocked(getViewerSpaces).mockResolvedValueOnce({ signedIn: false, name: '', spaces: [] })
    vi.mocked(getReadingOffer).mockImplementation(async ({ data }: { data: { kind: string } }) => ({
      ...offer(data.kind, 500),
      viewer: {
        userId: 'user-b',
        slug: 'other',
        balance: 500,
        creditsPending: false,
        subscribed: false,
        signupBonusReason: null,
      },
    }))
    vi.mocked(checkGuestUnlock).mockResolvedValueOnce({ status: 'account_switched' })

    await mount()
    await advance(0)
    // 年度判定未完成前卡片尚未挂载，此时页头 viewer-store 已确认访客
    expect(button()).toBeNull()

    // 年度判定完成后卡片延迟挂载，即使报价返回 B，仍按已锁存的访客身份拦下
    await act(async () => {
      resolveKind({ kind: 'annual-east' })
    })
    await advance(0)
    expect(button()).not.toBeNull()
    await act(async () => button()?.click())
    expect(fetchMock).not.toHaveBeenCalled()
    expect(checkReadingOffer).not.toHaveBeenCalled()
    expect(
      container.querySelector('[data-testid="reading-unlock"] [role="alert"]')?.textContent,
    ).toBe(m.account_errors_account_switched({}, { locale: testLocale('zh-Hant') }))
  })
})
