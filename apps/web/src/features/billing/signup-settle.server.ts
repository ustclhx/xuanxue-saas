import type { FreshSession } from '@xuanxue/auth'
import { grantSignupBonus, hasSignupBonus } from '@xuanxue/billing'
import { grantDailyCredits } from '@xuanxue/credits'
import type { Database } from '@xuanxue/db'
import type { BackgroundTasks, KeyValueStore } from '@xuanxue/platform'
import { log } from '@xuanxue/shared/log'
import { templateConfig } from '../../server/template-config.ts'
import type { CreditsArrival } from '../credits/arrival.ts'
import { checkDailyCredits, type DailyCreditsCheck } from '../credits/daily.server.ts'
import { signupBonusConfig, signupBonusCreditsFor } from './signup-eligibility.ts'

// 注册赠送与首日每日积分的发放时机（openspec move-sign-in-near-database）：登录响应返回之后才发，不让访客等。
// 三处可能同时发放：登录响应之后、登录后几分钟内第一次读余额、账户页手动领取。资格与「每个规范化邮箱只发一次」
// 都由 grantSignupBonus / grantDailyCredits 的事务决定，谁先谁后结果都一样。

/** 登录后多久内，读余额的页面先确认赠送已到账；登录响应之后的发放最多跑 30 秒 */
const RECENT_MS = 5 * 60_000

/**
 * 刚登录时打开一个页面，注册赠送的核对与当天每日积分的检查合计最多等这么久。登录 Worker 在响应返回时就开始发，
 * 通常一秒左右办完；数据库慢、锁被占住或要由页面自己跨洋发放时，先打开页面，发放转到后台继续，
 * 页面拿到「还在到账」后自己重新读余额（credits/arrival.ts）。
 */
export const SETTLE_WAIT_MS = 3_000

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

/** 读余额之前核对的结果，交给随后的每日积分检查（checkDailyWithin）共用同一个时限 */
export interface RecentSignIn {
  readonly arrival: CreditsArrival
  /** 等到这个时刻（毫秒时间戳）为止；null 表示登录已久，每日积分照常等到办完 */
  readonly deadline: number | null
}

/** 不核对注册赠送、也不限时：登录已久，或页面不读余额 */
export const NOT_RECENT: RecentSignIn = { arrival: 'settled', deadline: null }

const settled = new WeakMap<FreshSession['session'], Promise<RecentSignIn>>()

/**
 * 登录后几分钟内读余额之前调用：响应之后的发放可能还在进行，先等它办完（同一账户的发放按 owner 锁排队），
 * 登录后第一眼的余额、解锁卡「够不够」和账户页的领取状态才是对的。最多等 SETTLE_WAIT_MS，
 * 到时还没办完返回 `pending`，调用方不能把这时的余额当成真的不够。
 * 登录已久的会话直接返回，不多查。
 */
export function settleRecentSignIn(input: {
  db: Database
  cache: KeyValueStore
  background: BackgroundTasks | undefined
  fresh: FreshSession
}): Promise<RecentSignIn> {
  const { user, session } = input.fresh
  if (session.impersonatedBy) return Promise.resolve(NOT_RECENT)
  // 一次页面请求会并行读好几份数据，共用一次核对
  let pending = settled.get(session)
  if (!pending) {
    pending = settle(input, user, session)
    settled.set(session, pending)
  }
  return pending
}

async function settle(
  input: Parameters<typeof settleRecentSignIn>[0],
  user: FreshSession['user'],
  session: FreshSession['session'],
): Promise<RecentSignIn> {
  const now = Date.now()
  const recent = (at: Date) => now - at.getTime() < RECENT_MS
  const eligible = user.emailVerified && signupBonusCreditsFor(user.createdAt) > 0
  // 已登录的账户点验证链接不会换会话，验证会更新 updatedAt
  const updated = eligible && recent(user.updatedAt)
  if (!recent(session.createdAt) && !updated) return NOT_RECENT
  const deadline = now + SETTLE_WAIT_MS
  // 老账户没有注册赠送要核对，随后的每日积分仍受同一时限
  if (!eligible) return { arrival: 'settled', deadline }
  const done = await waitUntilDeadline(settleOnce(input, updated), deadline, input.background, {
    userId: user.id,
  })
  return { arrival: done.late ? 'pending' : done.value ? 'settled' : 'failed', deadline }
}

/** 应用区与解锁报价读余额之前的每日积分检查：刚登录时只用注册赠送核对剩下的时间，到时转到后台继续 */
export async function checkDailyWithin(
  { arrival, deadline }: RecentSignIn,
  background: BackgroundTasks | undefined,
  daily: Parameters<typeof checkDailyCredits>[0],
): Promise<{ readonly daily: DailyCreditsCheck | null; readonly arrival: CreditsArrival }> {
  const work = checkDailyCredits(daily)
  if (deadline === null) return { daily: await work, arrival }
  const done = await waitUntilDeadline(work, deadline, background, { userId: daily.user.id })
  if (done.late) return { daily: null, arrival: 'pending' }
  // 返回 null 是这次没查成（checkDailyCredits 已记日志），下次访问再试
  return { daily: done.value, arrival: done.value || arrival !== 'settled' ? arrival : 'failed' }
}

async function waitUntilDeadline<T>(
  work: Promise<T>,
  deadline: number,
  background: BackgroundTasks | undefined,
  fields: { readonly userId: string },
): Promise<{ readonly late: false; readonly value: T } | { readonly late: true }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<{ late: true }>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, deadline - Date.now()), { late: true })
  })
  const result = await Promise.race([
    work.then((value) => ({ late: false as const, value })),
    late,
  ]).finally(() => clearTimeout(timer))
  if (result.late) {
    log.warn('credits.signup.settle_slow', fields)
    background?.waitUntil(work)
  }
  return result
}

/** 返回 false 表示这次确定没办成 */
async function settleOnce(
  { db, cache, fresh }: Omit<Parameters<typeof settleRecentSignIn>[0], 'background'>,
  newAccount: boolean,
): Promise<boolean> {
  const key = `signup-settled:${fresh.session.id}`
  // 缓存只省去重复核对：读写失败就再查一次库
  if (await cache.get(key).catch(() => null)) return true
  const done = newAccount
    ? (await hasSignupBonus(db, fresh.user.id).catch(() => false)) ||
      (await settleNewAccountCredits(db, fresh.user.id))
    : await settleSignupBonus(db, fresh.user.id)
  if (done) await cache.put(key, '1', { expirationTtl: RECENT_MS / 1000 }).catch(() => {})
  return done
}
