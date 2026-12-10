import { createFileRoute, Link } from '@tanstack/react-router'
import { Button } from '@xuanxue/ui'
import { AuthLayout, FormAlert, StatusAlert } from '../../features/auth/auth-layout.tsx'
import { authErrorMessage } from '../../features/auth/errors.ts'
import { getEmailVerificationState } from '../../features/auth/options.functions.ts'
import { homePath } from '../../features/auth/sign-in-destination.ts'
import { compactSearch, optionalString } from '../../features/routing/search.ts'
import { authPageHead } from '../../features/seo/metadata.ts'
import { rootSite } from '../../features/seo/site-title.ts'
import { m } from '../../paraglide/messages.js'
import { getLocale } from '../../paraglide/runtime.js'

/** 按当前请求或页面语言读取文案，避免在模块初始化时固定语言。 */
const COPY = {
  get metaTitle() {
    return m.auth_email_verification()
  },
  get successTitle() {
    return m.auth_email_verified()
  },
  get success() {
    return m.auth_your_email_address_has_been_verified()
  },
  get continue() {
    return m.auth_continue()
  },
  get failureTitle() {
    return m.auth_verification_failed()
  },
  get failureHint() {
    return m.auth_sign_in_to_receive_a_new_verification_email()
  },
  get signIn() {
    return m.auth_back_to_sign_in()
  },
} as const

/**
 * 邮箱验证结果页：验证邮件中的链接先到 /api/auth/verify-email，校验后 Better Auth 跳到这里
 * （发起验证时 callbackURL=/verify-email）。成功时不带参数且已自动登录；失败时带 ?error=<错误码>。
 */
export const Route = createFileRoute('/(auth)/verify-email')({
  validateSearch: (search: Record<string, unknown>) =>
    compactSearch({
      error: optionalString(search.error),
    }),
  loader: () => getEmailVerificationState(),
  // head 随路由树进入所有页面的首屏脚本：只取标题这一条文案，整份文案对象留在页面组件分包
  head: ({ matches }) =>
    authPageHead('/verify-email', getLocale(), m.auth_email_verification(), rootSite(matches)),
  component: VerifyEmailPage,
})

function VerifyEmailPage() {
  const { error } = Route.useSearch()
  const { verified } = Route.useLoaderData()
  if (error || !verified) {
    return (
      <AuthLayout title={error ? COPY.failureTitle : COPY.metaTitle}>
        <FormAlert message={error ? authErrorMessage(error) : m.auth_verification_link_invalid()} />
        <p className="text-muted-foreground text-body">{COPY.failureHint}</p>
        <Button asChild variant="outline">
          <Link to="/login">{COPY.signIn}</Link>
        </Button>
      </AuthLayout>
    )
  }
  return (
    <AuthLayout title={COPY.successTitle}>
      <StatusAlert>{COPY.success}</StatusAlert>
      <Button asChild>
        <a href={homePath()}>{COPY.continue}</a>
      </Button>
    </AuthLayout>
  )
}
