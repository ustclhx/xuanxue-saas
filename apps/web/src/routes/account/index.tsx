import { createFileRoute } from '@tanstack/react-router'
import { usePageAccount } from '../../features/auth/page-account.ts'
import { SignupBonusSection } from '../../features/billing/signup-section.tsx'
import { DeletionSection } from '../../features/deletion/deletion-section.tsx'
import { useSignedInHint } from '../../features/i18n/signed-in.ts'
import { SiteHeader } from '../../features/marketing/site-header.tsx'
import { compactSearch, optionalString } from '../../features/routing/search.ts'
import { siteTitle } from '../../features/seo/site-title.ts'
import { getAccount } from '../../features/settings/account.functions.ts'
import {
  EmailVerificationSection,
  PasswordSection,
  PreferencesSection,
  ProfileSection,
  TwoFactorSection,
} from '../../features/settings/account-sections.tsx'
import { ACCOUNT_COPY } from '../../features/settings/copy.ts'
import { m } from '../../paraglide/messages.js'

// 用户设置页（tasks.md 5.2）：不在 /app/$slug 下，属于用户本人而非某个账户
export const Route = createFileRoute('/account/')({
  // 邮箱验证链接失败时 Better Auth 重定向回 callbackURL 并带上 ?error=
  validateSearch: (search: Record<string, unknown>) =>
    compactSearch({
      error: optionalString(search.error),
    }),
  loader: () => getAccount(),
  // head 随路由树进入所有页面的首屏脚本：只取标题这一条文案，整份文案对象留在页面组件分包
  head: ({ matches }) => ({ meta: [{ title: siteTitle(m.account_title(), matches) }] }),
  component: AccountPage,
})

function AccountPage() {
  useSignedInHint()
  const account = Route.useLoaderData()
  const { error } = Route.useSearch()
  const { user } = account
  // 写账号设置的全局控件带上本页加载的账号（page-account.ts）
  usePageAccount(user.id)
  // 与应用区同一页头：回到站点、进入账户和「退出登录」都在页头个人菜单里，本页不再是没有出口的单页
  return (
    <div className="flex min-h-svh flex-col bg-background text-foreground">
      <SiteHeader viewer={account.viewer} />
      <main id="main" className="mx-auto grid w-full max-w-2xl gap-6 px-4 py-12">
        <h1 className="font-semibold text-heading-lg">{ACCOUNT_COPY.heading}</h1>
        <ProfileSection user={user} />
        <PreferencesSection user={user} locales={account.locales} />
        <EmailVerificationSection user={user} callbackError={error} />
        <SignupBonusSection
          userId={user.id}
          email={user.email}
          verified={user.emailVerified}
          credits={account.signupBonusCredits}
          granted={account.signupBonusGranted}
          reason={account.signupBonusReason}
          pending={account.signupBonusPending}
        />
        <PasswordSection user={user} hasPassword={account.hasPassword} />
        {account.twoFactorAvailable && (
          <TwoFactorSection user={user} hasPassword={account.hasPassword} />
        )}
        <DeletionSection
          accountUserId={user.id}
          supportEmail={account.supportEmail}
          refundReminder={account.deletionRefunds}
        />
      </main>
    </div>
  )
}
