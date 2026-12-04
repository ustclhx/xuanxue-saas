// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SiteContext } from '../site/context.tsx'
import { getUnlockSignIn } from './unlock-auth.functions.ts'
import { UnlockRegisterHint, UnlockSignInPage } from './unlock-sign-in.tsx'

vi.mock('../../paraglide/runtime.js', async (original) => {
  const actual = await original<typeof import('../../paraglide/runtime.js')>()
  return { ...actual, getLocale: () => locale }
})
// 外框依赖路由与语言菜单，这里只看框内的标题、副标题、按钮与页脚
vi.mock('../auth/auth-layout.tsx', async (original) => ({
  ...(await original<typeof import('../auth/auth-layout.tsx')>()),
  AuthLayout: ({
    title,
    description,
    footer,
    children,
  }: {
    title: ReactNode
    description: ReactNode
    footer: ReactNode
    children: ReactNode
  }) => (
    <main>
      <h1>{title}</h1>
      <p data-testid="description">{description}</p>
      {children}
      <footer>{footer}</footer>
    </main>
  ),
}))
let locale = 'en'
vi.mock('./unlock-auth.functions.ts', () => ({ getUnlockSignIn: vi.fn() }))
vi.mock('../auth/oauth-button.tsx', () => ({
  LastUsedBadge: () => null,
  OAuthButton: ({ variant }: { variant: string }) => (
    <button type="button" data-testid="google" data-variant={variant}>
      Continue with Google
    </button>
  ),
}))

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const onSignIn = vi.fn()
const render = (credits: number, signupBonus: number) =>
  act(async () =>
    root.render(
      <UnlockSignInPage
        unlock={{ kind: 'numerology-full', credits, signupBonus }}
        options={{ oauth: ['google'], lastMethod: null }}
        callbackError={undefined}
        emailForm={<input type="email" aria-label="Email" />}
        onSignIn={onSignIn}
      />,
    ),
  )
const google = () => container.querySelector('[data-testid="google"]')
const buttonNamed = (name: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent === name)

describe('从解锁进入的登录页（unlock-login-funnel）', () => {
  it('默认：标题是这份详批，副标题写赠送与免费，Google 实心，邮箱收起', async () => {
    await render(10, 15)
    expect(container.querySelector('h1')?.textContent).toBe('Your full numerology reading')
    expect(container.querySelector('[data-testid="description"]')?.textContent).toBe(
      'Eligible first sign\u2011ups get 15 credits (once per email; some email domains excluded), so this reading is free.',
    )
    expect(google()?.getAttribute('data-variant')).toBe('default')
    expect(buttonNamed('Continue with email')).toBeTruthy()
    expect(container.querySelector('input[type="email"]')).toBeNull()
  })

  it('点「用邮箱继续」：Google 退回描边，展开验证码表单并聚焦邮箱', async () => {
    await render(10, 15)
    await act(async () => buttonNamed('Continue with email')?.click())
    expect(google()?.getAttribute('data-variant')).toBe('outline')
    expect(buttonNamed('Continue with email')).toBeUndefined()
    const email = container.querySelector('input[type="email"]')
    expect(email).toBeTruthy()
    expect(document.activeElement).toBe(email)
  })

  it('价格高于赠送时不写免费；没有赠送时只说回跳', async () => {
    await render(16, 15)
    expect(container.textContent).not.toMatch(/free/i)
    // 不够付时说明需要的积分，不承诺自动生成
    expect(container.querySelector('[data-testid="description"]')?.textContent).toContain(
      'This reading needs 16 credits',
    )
    await render(10, 0)
    expect(container.textContent).not.toMatch(/free/i)
    expect(container.querySelector('[data-testid="description"]')?.textContent).toBe(
      'Sign up or sign in to return to your results page and continue.',
    )
  })

  it('「已有账号？登录」交回原登录界面，旁边不写免费', async () => {
    await render(10, 15)
    const footer = container.querySelector('footer')
    expect(footer?.textContent).toBe('Already have an account? Sign in')
    await act(async () => buttonNamed('Sign in')?.click())
    expect(onSignIn).toHaveBeenCalledTimes(1)
  })
})

describe('注册页提示', () => {
  const hint = async (signupBonus: number | null) => {
    vi.mocked(getUnlockSignIn).mockResolvedValue(
      signupBonus === null ? null : { kind: 'saju-full', credits: 10, signupBonus },
    )
    await act(async () =>
      root.render(
        <SiteContext.Provider value="east">
          <UnlockRegisterHint redirect="/ko/saju?unlock=tok" />
        </SiteContext.Provider>,
      ),
    )
  }

  it('从解锁来且有赠送：说明密码注册要先验证邮箱，不写免费', async () => {
    await hint(15)
    const node = container.querySelector('[data-testid="unlock-register-hint"]')
    expect(node?.textContent).toContain('15 credits')
    expect(node?.textContent).not.toMatch(/free/i)
    // 英文不加 keep-all
    expect(node?.className).not.toContain('break-keep')
  })

  // keep-all 只给韩语：中文、日文词间没有空格，加了会整句不换行而溢出（第三轮截图日文主文案溢出）
  it('韩语加 break-keep，日文、中文不加', async () => {
    for (const [lang, keep] of [
      ['ko', true],
      ['ja', false],
      ['zh-Hant', false],
    ] as const) {
      locale = lang
      await hint(15)
      const node = container.querySelector('[data-testid="unlock-register-hint"]')
      expect(node?.className?.includes('break-keep') ?? false, lang).toBe(keep)
    }
    locale = 'en'
  })

  it('不是从解锁来或没有赠送时不显示', async () => {
    await hint(null)
    expect(container.textContent).toBe('')
    await hint(0)
    expect(container.textContent).toBe('')
  })
})
