// @vitest-environment happy-dom
// 结账回跳页（routes/app/$slug/billing-return.tsx）：PayPal 未在配置中启用时，旧 PayPal 回跳不发确认请求、
// 不显示重试、不带支付结果标记，直接回到发起页面或账单页；Stripe 回跳行为不变；重新启用后 PayPal 照常确认。
// 两种状态各用显式配置（审查 #384 第 1 轮）。
import { act, cleanup, render, waitFor } from '@testing-library/react'
import type { ComponentType, ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { overwriteGetLocale } from '../../paraglide/runtime.js'
import { pageAccountId, usePageAccount } from '../auth/page-account.ts'
import { SiteContext } from '../site/context.tsx'

const state = vi.hoisted(() => ({
  providers: ['stripe'] as string[],
  search: {} as Record<string, string>,
  workspacePage: { user: { id: 'user-a' } } as { user: { id: string } } | undefined,
  confirm: vi.fn(async () => ({ ok: true })),
  receipt: vi.fn(async () => ({ received: false })),
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: object) => ({
    options,
    useParams: () => ({ slug: 'personal' }),
    useSearch: () => state.search,
    useRouteContext: () => ({ workspacePage: state.workspacePage }),
  }),
  notFound: () => new Error('not found'),
  redirect: (options: { href: string }) => ({ redirect: options.href }),
  Link: ({ children }: { children: ReactNode }) => <a href="/billing">{children}</a>,
}))
vi.mock('../app-shell/space-frame.tsx', () => ({
  SpacePage: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}))
vi.mock('./customer.functions.ts', () => ({
  confirmCustomerCheckout: state.confirm,
  getCheckoutReceipt: state.receipt,
}))
vi.mock('../../server/template-config.ts', () => ({
  templateConfig: {
    billing: {
      enabled: true,
      get providers() {
        return state.providers
      },
    },
    i18n: { locales: ['en', 'ko'] },
    sites: {
      west: { supportEmail: 'support@arcanumber.com' },
      east: { supportEmail: 'support@ganjiday.com' },
    },
  },
}))

import { Route } from '../../routes/app/$slug/billing-return.tsx'

const options = Route.options as unknown as {
  beforeLoad: (input: { params: { slug: string }; search: Record<string, string> }) => void
  component: ComponentType
}
function beforeLoad(search: Record<string, string>) {
  try {
    options.beforeLoad({ params: { slug: 'personal' }, search })
    return null
  } catch (thrown) {
    return thrown
  }
}

afterEach(() => {
  cleanup()
  state.workspacePage = { user: { id: 'user-a' } }
  vi.clearAllMocks()
})

it('PayPal off: an old PayPal return goes back without confirming or marking a result', async () => {
  state.providers = ['stripe']
  expect(beforeLoad({ provider: 'paypal', token: 'ORDER-TOKEN', returnTo: '/ko/pricing' })).toEqual(
    {
      redirect: '/ko/pricing',
    },
  )
  expect(beforeLoad({ provider: 'paypal', token: 'ORDER-TOKEN' })).toEqual({
    redirect: '/app/personal/billing',
  })
  // 即使页面被直接渲染，也不发确认请求、不显示重试按钮
  state.search = { provider: 'paypal', token: 'ORDER-TOKEN' }
  const view = render(<options.component />)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(state.confirm).not.toHaveBeenCalled()
  expect(view.container.querySelector('button')).toBeNull()
  expect(view.container.innerHTML).not.toContain('checkout=success')
})

it('PayPal off: Stripe returns keep their behavior', () => {
  state.providers = ['stripe']
  expect(beforeLoad({ provider: 'stripe', returnTo: '/ko/pricing' })).toEqual({
    redirect: '/ko/pricing?checkout=success',
  })
  expect(beforeLoad({ provider: 'stripe', canceled: 'true' })).toEqual({
    redirect: '/app/personal/billing?checkout=canceled',
  })
})

it('PayPal back on (config only): the PayPal return confirms the order again', async () => {
  state.providers = ['stripe', 'paypal']
  expect(beforeLoad({ provider: 'paypal', token: 'ORDER-TOKEN', returnTo: '/ko/pricing' })).toBe(
    null,
  )
  state.search = { provider: 'paypal', token: 'ORDER-TOKEN' }
  render(<options.component />)
  await waitFor(() =>
    expect(state.confirm).toHaveBeenCalledWith({
      data: {
        slug: 'personal',
        accountUserId: 'user-a',
        provider: 'paypal',
        providerRef: 'ORDER-TOKEN',
      },
    }),
  )
})

it('父子布局真实挂载顺序：子组件首次自动确认早于父布局 usePageAccount effect，仍携带 accountUserId（含失败后手动重试）', async () => {
  state.providers = ['stripe', 'paypal']
  state.search = { provider: 'paypal', token: 'ORDER-TOKEN' }
  state.workspacePage = { user: { id: 'user-parent' } }
  const seenPageAccountAtCall: (string | null)[] = []
  state.confirm
    .mockImplementationOnce(async () => {
      // 真实 React 挂载顺序：子组件的 useEffect 先于父布局的 useEffect，此时全局 pageAccountId() 仍为 null
      seenPageAccountAtCall.push(pageAccountId())
      return { ok: false, error: 'BILLING_UNAVAILABLE' }
    })
    .mockImplementationOnce(async () => {
      seenPageAccountAtCall.push(pageAccountId())
      return { ok: true }
    })

  function ParentLayout({ children }: { children: ReactNode }) {
    usePageAccount('user-parent')
    return <>{children}</>
  }

  const view = render(
    <ParentLayout>
      <options.component />
    </ParentLayout>,
  )
  await waitFor(() => expect(state.confirm).toHaveBeenCalledTimes(1))
  expect(seenPageAccountAtCall[0]).toBeNull()
  expect(state.confirm).toHaveBeenNthCalledWith(1, {
    data: {
      slug: 'personal',
      accountUserId: 'user-parent',
      provider: 'paypal',
      providerRef: 'ORDER-TOKEN',
    },
  })

  const retryButton = await waitFor(() => {
    const btn = view.container.querySelector('button')
    expect(btn).not.toBeNull()
    return btn as HTMLButtonElement
  })
  await act(async () => {
    retryButton.click()
  })
  await waitFor(() => expect(state.confirm).toHaveBeenCalledTimes(2))
  expect(seenPageAccountAtCall[1]).toBe('user-parent')
  expect(state.confirm).toHaveBeenNthCalledWith(2, {
    data: {
      slug: 'personal',
      accountUserId: 'user-parent',
      provider: 'paypal',
      providerRef: 'ORDER-TOKEN',
    },
  })
})

// 两站都有英文：45 秒仍未到账时的客服邮箱按请求站点（根布局按 Host 解析的 SiteContext），不按语言
it.each([
  ['east', 'support@ganjiday.com'],
  ['west', 'support@arcanumber.com'],
] as const)('英文的 %s 站回跳：慢提示给本站客服邮箱', async (site, email) => {
  vi.useFakeTimers()
  overwriteGetLocale(() => 'en')
  try {
    state.providers = ['stripe']
    state.search = { provider: 'stripe', providerRef: 'cs_test_1' }
    const view = render(
      <SiteContext value={site}>
        <options.component />
      </SiteContext>,
    )
    await act(() => vi.advanceTimersByTimeAsync(45_000))
    expect(state.receipt).toHaveBeenCalledWith({
      data: { slug: 'personal', provider: 'stripe', providerRef: 'cs_test_1' },
    })
    const links = [...view.container.querySelectorAll('a[href^="mailto:"]')]
    expect(links.map((link) => link.getAttribute('href'))).toEqual([`mailto:${email}`])
  } finally {
    vi.useRealTimers()
    overwriteGetLocale(() => 'en')
  }
})

// 回跳去向（specs/multi-site「账号与付费跨站可用」）：公开定价页与工具解锁的购买带 returnTo，付款或取消都回到原页、
// 不在本页查到账；只有从账单页直接购买（没有 returnTo）才停在本页按结账编号查到账
it.each([
  ['公开定价页购买', '/zh-hant/pricing', false, '/zh-hant/pricing?checkout=success'],
  ['公开定价页取消', '/zh-hant/pricing', true, '/zh-hant/pricing?checkout=canceled'],
  ['英文定价页购买', '/pricing', false, '/pricing?checkout=success'],
  ['工具解锁购买', '/ko/manseryeok', false, '/ko/manseryeok?checkout=success'],
] as const)('%s：回到原页，不在本页查到账', (_label, returnTo, canceled, redirect) => {
  state.providers = ['stripe']
  expect(
    beforeLoad({
      provider: 'stripe',
      providerRef: 'cs_test_1',
      returnTo,
      ...(canceled ? { canceled: 'true' } : {}),
    }),
  ).toEqual({ redirect })
  expect(state.receipt).not.toHaveBeenCalled()
})

it('账单页直接购买（没有 returnTo）：停在本页并按结账编号查到账', async () => {
  state.providers = ['stripe']
  expect(beforeLoad({ provider: 'stripe', providerRef: 'cs_test_1' })).toBeNull()
  state.search = { provider: 'stripe', providerRef: 'cs_test_1' }
  render(<options.component />)
  await waitFor(() =>
    expect(state.receipt).toHaveBeenCalledWith({
      data: { slug: 'personal', provider: 'stripe', providerRef: 'cs_test_1' },
    }),
  )
})
