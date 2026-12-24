import { useRouter } from '@tanstack/react-router'
import { Button } from '@xuanxue/ui'
import { useEffect, useState } from 'react'
import { m } from '../../paraglide/messages.js'
import { accountAuthClient } from '../auth/auth-client.ts'
import { sessionEndMessage } from '../auth/session-end.ts'
import { useMountedRef } from '../auth/use-mounted.ts'
import { useCreditsArrival } from '../credits/arrival.ts'
import { withEntryLocale } from '../i18n/entry-locale.ts'
import { usePageLocale } from '../i18n/page-locale.ts'
import { knownErrorMessage } from '../settings/copy.ts'
import { claimSignupBonus } from './signup.functions.ts'
import type { SignupBonusReason } from './signup-eligibility.ts'

export function SignupBonusSection({
  userId,
  verified,
  email,
  credits,
  granted = false,
  reason = null,
  pending = false,
}: {
  /** 页面加载时的用户：另一标签页换了账号时服务端拒绝（@xuanxue/auth/account-user） */
  userId: string
  email: string
  verified: boolean
  credits: number
  /** 本账户已经领到注册赠送：显示「已到账」，不显示领取按钮 */
  granted?: boolean
  /** 新账户拿不到注册赠送的原因：直接说明，不显示领取按钮 */
  reason?: SignupBonusReason | null
  /** 刚登录、赠送还在发：显示等待并重新读取，不显示领取按钮 */
  pending?: boolean
}) {
  const router = useRouter()
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(true), [])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  // 本次点击领取后的结局：领到或查明拿不到时立即换成结局说明、去掉按钮，不等整页刷新
  const [settled, setSettled] = useState<'granted' | SignupBonusReason | null>(null)
  const pageLocale = usePageLocale()
  const mounted = useMountedRef()
  const waiting = useCreditsArrival(pending, () => router.invalidate())
  if (credits <= 0) return null
  const outcome = settled ?? (granted ? 'granted' : reason)
  if (outcome)
    return (
      <section className="rounded-xl border p-6">
        <h2 className="font-semibold">{m.billing_signup_title()}</h2>
        <p role="status">
          {outcome === 'granted'
            ? message || m.billing_signup_received()
            : outcome === 'blacklisted'
              ? m.billing_signup_blacklisted()
              : m.billing_signup_already_claimed()}
        </p>
      </section>
    )
  if (waiting)
    return (
      <section className="rounded-xl border p-6">
        <h2 className="font-semibold">{m.billing_signup_title()}</h2>
        <p role="status">{m.billing_credits_arriving()}</p>
      </section>
    )
  async function claim() {
    setBusy(true)
    setMessage('')
    try {
      if (!verified) {
        const result = await accountAuthClient(userId).sendVerificationEmail({
          email,
          callbackURL: withEntryLocale('/account', pageLocale),
        })
        if (!mounted.current) return
        if (result.error)
          return setMessage(
            knownErrorMessage(result.error.code, pageLocale) ??
              m.billing_signup_error({}, { locale: pageLocale }),
          )
        setMessage(m.billing_signup_verification_sent())
      } else {
        const result = await claimSignupBonus({ data: { accountUserId: userId } })
        if (!mounted.current) return
        if (
          result.status === 'granted' ||
          result.status === 'already_claimed' ||
          result.status === 'blacklisted'
        ) {
          setSettled(result.status)
          // 账户页其他数据（余额等）随之刷新
          void router.invalidate()
        }
        setMessage(
          result.status === 'account_switched'
            ? (knownErrorMessage(result.code, pageLocale) ?? '')
            : result.status === 'granted'
              ? m.billing_signup_granted({ credits: result.credits })
              : result.status === 'already_claimed'
                ? m.billing_signup_already_claimed()
                : result.status === 'blacklisted'
                  ? m.billing_signup_blacklisted()
                  : result.status === 'unverified'
                    ? m.billing_signup_unverified({}, { locale: pageLocale })
                    : m.billing_signup_unavailable({}, { locale: pageLocale }),
        )
      }
    } catch (error) {
      if (!mounted.current) return
      setMessage(
        sessionEndMessage(error, pageLocale) ?? m.billing_signup_error({}, { locale: pageLocale }),
      )
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  return (
    <section data-testid="signup-credits" className="rounded-xl border p-6">
      <h2 className="font-semibold">{m.billing_signup_title()}</h2>
      <p>
        {verified
          ? m.billing_signup_verified_notice()
          : m.billing_signup_verification_notice({ credits })}
      </p>
      <Button type="button" disabled={!ready || busy} onClick={() => void claim()}>
        {busy
          ? m.billing_signup_wait()
          : verified
            ? m.billing_signup_claim()
            : m.billing_signup_verify({ credits })}
      </Button>
      {message && <p role="status">{message}</p>}
    </section>
  )
}
