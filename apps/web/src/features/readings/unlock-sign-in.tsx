import { Button, cn } from '@xuanxue/ui'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { m } from '../../paraglide/messages.js'
import { getLocale } from '../../paraglide/runtime.js'
import {
  AuthDivider,
  AuthLayout,
  authLinkClassName,
  FormAlert,
  StatusAlert,
} from '../auth/auth-layout.tsx'
import { authErrorMessage } from '../auth/errors.ts'
import { LastUsedBadge, OAuthButton } from '../auth/oauth-button.tsx'
import type { AuthUiOptions, LastLoginMethod } from '../auth/options.ts'
import { currentAppLocale } from '../i18n/page-locale.ts'
import { coversWithSignupBonus } from './signup-offer.ts'
import { readingTitle } from './title.ts'
import { getUnlockSignIn, type UnlockSignIn } from './unlock-auth.functions.ts'

/**
 * 从详批解锁进入的登录页（openspec unlock-login-funnel；设计稿 bot-4/designs/unlock-login SPEC 二）：
 * 标题是这份详批，副标题按注册赠送是否够付写；默认 Google 实心主按钮 +「用邮箱继续」，
 * 展开后 Google 退回描边、邮箱验证码表单的提交是这一屏唯一的实心按钮。
 * 「已有账号？登录」交回登录页渲染原界面；登录、注册与验证码的行为都是现有组件，这里只决定展示。
 */
export function UnlockSignInPage({
  unlock,
  options,
  callbackError,
  emailForm,
  onSignIn,
}: {
  unlock: UnlockSignIn
  options: Pick<AuthUiOptions, 'oauth'> & { readonly lastMethod: LastLoginMethod | null }
  callbackError: string | undefined
  /** 现有邮箱验证码表单（新邮箱直接建号并验证，注册赠送当场到账） */
  emailForm: ReactNode
  onSignIn: () => void
}) {
  const [email, setEmail] = useState(false)
  // 韩语不在词中间断行（设计稿 SPEC 一、三）；中文、日文词间没有空格，keep-all 会整句不换行而溢出
  const keep = currentAppLocale() === 'ko' && 'break-keep'
  // 与 AuthLayout 内的控件一致：水合前禁用，避免点了没反应
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => setHydrated(true), [])
  const description =
    unlock.signupBonus <= 0
      ? m.readings_unlock_signin_plain()
      : coversWithSignupBonus(unlock.credits, unlock.signupBonus)
        ? m.readings_unlock_signin_free({ bonus: String(unlock.signupBonus) })
        : m.readings_unlock_signin_bonus({
            bonus: String(unlock.signupBonus),
            credits: String(unlock.credits),
          })
  return (
    <AuthLayout
      title={
        <span className={cn('text-balance', keep)}>
          {m.readings_unlock_signin_title({ title: readingTitle(unlock.kind) })}
        </span>
      }
      description={<span className={cn('text-balance', keep)}>{description}</span>}
      footer={
        <p>
          {m.readings_unlock_have_account()}{' '}
          <button
            type="button"
            disabled={!hydrated}
            onClick={onSignIn}
            className={authLinkClassName}
          >
            {m.auth_sign_in()}
          </button>
        </p>
      }
    >
      <div data-testid="unlock-sign-in" className="contents">
        {callbackError ? <FormAlert message={authErrorMessage(callbackError)} /> : null}
        {options.oauth.length > 0 ? (
          <div className="grid gap-3">
            {options.oauth.map((provider) => (
              <OAuthButton
                key={provider}
                provider={provider}
                lastUsed={options.lastMethod === provider}
                variant={email ? 'outline' : 'default'}
              />
            ))}
            {!email ? (
              <Button type="button" variant="outline" onClick={() => setEmail(true)}>
                {m.readings_unlock_signin_email()}
              </Button>
            ) : null}
          </div>
        ) : null}
        {email || options.oauth.length === 0 ? (
          <>
            {options.oauth.length > 0 ? <AuthDivider>{m.auth_divider_email()}</AuthDivider> : null}
            {options.lastMethod === 'email-otp' ? (
              <div className="flex justify-end">
                <LastUsedBadge />
              </div>
            ) : null}
            {email ? <AutoFocusEmail>{emailForm}</AutoFocusEmail> : emailForm}
          </>
        ) : null}
      </div>
    </AuthLayout>
  )
}

/** 点「用邮箱继续」展开后把焦点移到邮箱输入框（设计稿 SPEC 二），只在展开时做一次 */
function AutoFocusEmail({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector<HTMLInputElement>('input[type="email"]')?.focus()
  }, [])
  return (
    <div ref={ref} className="contents">
      {children}
    </div>
  )
}

/**
 * 注册页提示（设计稿 SPEC 三）：从解锁来、有注册赠送时说明密码注册要先验证邮箱才到账，
 * Google 或邮箱验证码可以立即到账。不写「免费」。解锁上下文在这里取（注册路由不加加载代码，首页脚本预算）。
 */
export function UnlockRegisterHint({ redirect }: { redirect: string }) {
  const [unlock, setUnlock] = useState<UnlockSignIn | null>(null)
  useEffect(() => {
    getUnlockSignIn({ data: { redirect, locale: getLocale() } }).then(setUnlock, () =>
      setUnlock(null),
    )
  }, [redirect])
  if (!unlock || unlock.signupBonus <= 0) return null
  return (
    <div
      data-testid="unlock-register-hint"
      className={currentAppLocale() === 'ko' ? 'break-keep' : undefined}
    >
      <StatusAlert>
        {m.readings_unlock_register_hint({ bonus: String(unlock.signupBonus) })}
      </StatusAlert>
    </div>
  )
}
