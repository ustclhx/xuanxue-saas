import type { TemplateConfig } from '@xuanxue/config'
import { CreditsError, grant, lockWorkspaceCredits } from '@xuanxue/credits'
import { creditGrant, type Database, member, organization, setting, user } from '@xuanxue/db'
import {
  AppError,
  isSignupEmailBlacklisted,
  normalizeSignupEmail,
  parseSignupBonusDomainBlacklist,
  SIGNUP_BONUS_DOMAIN_BLACKLIST_KEY,
} from '@xuanxue/shared'
import { and, eq, isNull, sql } from 'drizzle-orm'

export { SIGNUP_BONUS_DOMAIN_BLACKLIST_KEY }

export type SignupBonusResult =
  | { status: 'granted'; credits: number }
  | { status: 'already_claimed' | 'unverified' | 'blacklisted' | 'disabled' }

// 增长名单与删号清理共用同一规范化规则，实现放在 shared，避免 auth 反向依赖 billing。
export { normalizeSignupEmail }

/** 只用到 select：数据库与事务都可传入 */
type Reader = Pick<Database, 'select'>

/**
 * 发放与页面说明共用的资格判定（不含全局去重）：未验证、黑名单，否则给出全局去重键。
 * 规则只写在这里，grantSignupBonus 与 signupBonusStanding 都经它判断。
 */
async function signupBonusGate(
  db: Reader,
  account: { email: string; emailVerified: boolean },
): Promise<{ status: 'unverified' | 'blacklisted' } | { status: 'open'; sourceRef: string }> {
  if (!account.emailVerified) return { status: 'unverified' }
  const normalized = normalizeSignupEmail(account.email)
  const [persisted] = await db
    .select({ value: setting.value })
    .from(setting)
    .where(eq(setting.key, SIGNUP_BONUS_DOMAIN_BLACKLIST_KEY))
  const domains = persisted ? parseSignupBonusDomainBlacklist(persisted.value) : []
  if (isSignupEmailBlacklisted(account.email, domains)) return { status: 'blacklisted' }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized))
  const sourceRef = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  return { status: 'open', sourceRef }
}

/** 已领取这一规范化邮箱注册赠送的空间（两站共享）；没人领过为 null */
async function signupBonusClaimant(db: Reader, sourceRef: string): Promise<string | null> {
  const [claimed] = await db
    .select({ workspaceId: creditGrant.workspaceId })
    .from(creditGrant)
    .where(and(eq(creditGrant.source, 'signup'), eq(creditGrant.sourceRef, sourceRef)))
  return claimed?.workspaceId ?? null
}

/** 只读：本账户个人空间（id 即用户 id）是否已有注册赠送 */
export async function hasSignupBonus(db: Reader, userId: string): Promise<boolean> {
  const [own] = await db
    .select({ id: creditGrant.id })
    .from(creditGrant)
    .where(and(eq(creditGrant.workspaceId, userId), eq(creditGrant.source, 'signup')))
    .limit(1)
  return own !== undefined
}

/**
 * 只读：这个账户的注册赠送现状，供页面说明为什么没有到账。不加锁、不写入，不改变发放结果。
 * `granted` 本账户个人空间（id 即用户 id）已有注册赠送——先查这一条，已领到的账户之后即使域名被排除
 * 或邮箱变化，也不会被说成没发；`already_claimed` 同一规范化邮箱已由其他账户领取；
 * `eligible` 还没人领、满足条件。`account` 由调用方读好传入，避免重复查用户表。
 */
export type SignupBonusStanding =
  | 'granted'
  | 'already_claimed'
  | 'blacklisted'
  | 'unverified'
  | 'disabled'
  | 'eligible'

export async function signupBonusStanding(input: {
  db: Database
  account: { id: string; email: string; emailVerified: boolean }
  config: Pick<TemplateConfig['billing'], 'signupBonusCredits'>
}): Promise<SignupBonusStanding> {
  const { db, account, config } = input
  if (config.signupBonusCredits <= 0) return 'disabled'
  if (await hasSignupBonus(db, account.id)) return 'granted'
  const gate = await signupBonusGate(db, account)
  if (gate.status !== 'open') return gate.status
  const claimant = await signupBonusClaimant(db, gate.sourceRef)
  if (!claimant) return 'eligible'
  return claimant === account.id ? 'granted' : 'already_claimed'
}

/** No session/cookie email or verified flag is accepted. The database owns eligibility. */
export async function grantSignupBonus(input: {
  db: Database
  userId: string
  config: Pick<TemplateConfig['billing'], 'signupBonusCredits'>
}): Promise<SignupBonusResult> {
  const { db, userId, config } = input
  if (config.signupBonusCredits <= 0) return { status: 'disabled' }
  return db.transaction(async (tx): Promise<SignupBonusResult> => {
    // Same owner lock/order as account deletion: eligibility cannot race deletion.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`owner:${userId}`}, 0))`)
    const [account] = await tx.select().from(user).where(eq(user.id, userId)).for('share')
    if (!account) throw new AppError('USER_NOT_FOUND', 'Account unavailable', { status: 404 })
    const [personal] = await tx
      .select({ id: organization.id })
      .from(organization)
      .innerJoin(member, eq(member.organizationId, organization.id))
      .where(
        and(
          eq(organization.id, userId),
          eq(organization.isPersonal, true),
          isNull(organization.deletedAt),
          eq(member.userId, userId),
          eq(member.role, 'owner'),
        ),
      )
    if (!personal)
      throw new AppError('PERSONAL_WORKSPACE_REQUIRED', 'Personal account unavailable', {
        status: 403,
      })
    if (account.banned)
      throw new AppError('ACCOUNT_UNAVAILABLE', 'Account unavailable', { status: 403 })
    const gate = await signupBonusGate(tx, account)
    if (gate.status !== 'open') return { status: gate.status }
    const { sourceRef } = gate
    await lockWorkspaceCredits(tx, personal.id)
    if (await signupBonusClaimant(tx, sourceRef)) return { status: 'already_claimed' }
    try {
      await grant(
        db,
        {
          workspaceId: personal.id,
          source: 'signup',
          sourceRef,
          amount: config.signupBonusCredits,
          paymentId: null,
          expiresAt: null,
        },
        tx,
      )
    } catch (error) {
      // The global key may have been concurrently claimed by another workspace.
      if (error instanceof CreditsError && error.code === 'SOURCE_ALREADY_GRANTED') {
        return { status: 'already_claimed' }
      }
      throw error
    }
    return { status: 'granted', credits: config.signupBonusCredits }
  })
}
