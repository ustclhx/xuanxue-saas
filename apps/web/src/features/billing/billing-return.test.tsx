// @vitest-environment happy-dom
// 结账回跳页（routes/app/$slug/billing-return.tsx）：PayPal 未在配置中启用时，旧 PayPal 回跳不发确认请求、
// 不显示重试、不带支付结果标记，直接回到发起页面或账单页；Stripe 回跳行为不变；重新启用后 PayPal 照常确认。
// 两种状态各用显式配置（审查 #384 第 1 轮）。
import { cleanup, render, waitFor } from '@testing-library/react'
import type { ComponentType, ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  providers: ['stripe'] as string[],
  search: {} as Record<string, string>,
  confirm: vi.fn(async () => ({ ok: true })),
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: object) => ({
    options,
    useParams: () => ({ slug: 'personal' }),
    useSearch: () => state.search,
  }),
  notFound: () => new Error('not found'),
  redirect: (options: { href: string }) => ({ redirect: options.href }),
  Link: ({ children }: { children: ReactNode }) => <a href="/billing">{children}</a>,
}))
vi.mock('../app-shell/space-frame.tsx', () => ({
  SpacePage: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}))
vi.mock('./customer.functions.ts', () => ({ confirmCustomerCheckout: state.confirm }))
vi.mock('../../server/template-config.ts', () => ({
  templateConfig: {
    billing: {
      enabled: true,
      get providers() {
        return state.providers
      },
    },
    i18n: { locales: ['en', 'ko'] },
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
      data: { slug: 'personal', provider: 'paypal', providerRef: 'ORDER-TOKEN' },
    }),
  )
})
