import type { FreshSession } from '@xuanxue/auth'
import { grantSignupBonus, hasSignupBonus } from '@xuanxue/billing'
import { grantDailyCredits } from '@xuanxue/credits'
import type { Database } from '@xuanxue/db'
import type { KeyValueStore } from '@xuanxue/platform'
import { log } from '@xuanxue/shared/log'
import { templateConfig } from '../../server/template-config.ts'
import { signupBonusConfig, signupBonusCreditsFor } from './signup-eligibility.ts'

// 注册赠送与首日每日积分的发放时机（openspec move-sign-in-near-database）：登录响应返回之后才发，不让访客等。
// 三处可能同时发放：登录响应之后、登录后几分钟内第一次读余额、账户页手动领取。资格与「每个规范化邮箱只发一次」
// 都由 grantSignupBonus / grantDailyCredits 的事务决定，谁先谁后结果都一样。

/** 登录后多久内，读余额的页面先确认赠送已到账；登录响应之后的发放最多跑 30 秒 */
const RECENT_MS = 5 * 60_000

/**
 * 给新注册或刚验证邮箱的账户发首日积分与注册赠送。先发每日再发注册赠送：注册赠送到账就表示两份都处理过了，
 * 中途断掉时注册赠送一定还没发，下次登录会补上。
 */
export async function settleNewAccountCredits(db: Database, userId: string): Promise<boolean> {
  if (!templateConfig.credits.enabled) return true
  if (templateConfig.credits.dailyEnabled) {
    try {
      await grantDailyCredits({ db, userId, enabled: true })
    } catch (error) {
      log.warn('credits.daily.verify_claim_failed', { userId, error })
    }
  }
  return settleSignupBonus(db, userId)
}

/**
 * 符合资格但还没领到注册赠送时补发；已经领到的只查一次库。返回 false 表示没办成：
 * 只记日志，不影响登录和页面，下次登录再补。
 */
export async function settleSignupBonus(db: Database, userId: string): Promise<boolean> {
  try {
    if (await hasSignupBonus(db, userId)) return true
    await grantSignupBonus({ db, userId, config: await signupBonusConfig(db, userId) })
    return true
  } catch (error) {
    log.error('credits.signup.grant_failed', { userId, error })
    return false
  }
}

const settled = new WeakMap<FreshSession['session'], Promise<void>>()

/**
 * 登录后几分钟内读余额之前调用：响应之后的发放可能还在进行，先等它办完（同一账户的发放按 owner 锁排队），
 * 登录后第一眼的余额、解锁卡「够不够」和账户页的领取状态才是对的。老账户与登录已久的会话直接返回，不多查。
 */
export function settleRecentSignIn(input: {
  db: Database
  cache: KeyValueStore
  fresh: FreshSession
}): Promise<void> {
  const { user, session } = input.fresh
  const recent = (at: Date) => Date.now() - at.getTime() < RECENT_MS
  if (
    session.impersonatedBy ||
    !user.emailVerified ||
    signupBonusCreditsFor(user.createdAt) <= 0 ||
    // 已登录的账户点验证链接不会换会话，验证会更新 updatedAt
    !(recent(session.createdAt) || recent(user.updatedAt))
  )
    return Promise.resolve()
  // 一次页面请求会并行读好几份数据，共用一次核对
  let pending = settled.get(session)
  if (!pending) {
    pending = settleOnce(input, recent(user.updatedAt))
    settled.set(session, pending)
  }
  return pending
}

async function settleOnce(
  { db, cache, fresh }: Parameters<typeof settleRecentSignIn>[0],
  newAccount: boolean,
): Promise<void> {
  const key = `signup-settled:${fresh.session.id}`
  // 缓存只省去重复核对：读写失败就再查一次库
  if (await cache.get(key).catch(() => null)) return
  const done = newAccount
    ? (await hasSignupBonus(db, fresh.user.id).catch(() => false)) ||
      (await settleNewAccountCredits(db, fresh.user.id))
    : await settleSignupBonus(db, fresh.user.id)
  if (done) await cache.put(key, '1', { expirationTtl: RECENT_MS / 1000 }).catch(() => {})
}
