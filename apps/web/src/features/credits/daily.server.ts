import { type DailyCreditsResult, getDailyCreditsClaim, grantDailyCredits } from '@xuanxue/credits'
import type { Database } from '@xuanxue/db'
import type { KeyValueStore } from '@xuanxue/platform'
import { AppError } from '@xuanxue/shared'
import { log } from '@xuanxue/shared/log'

/**
 * `claimed_elsewhere`：今天的每日积分被同一规范化邮箱的其他账户（另一站或别名）领走，本账户今天是 0。
 * 与本账户自己已领的 `already_claimed` 区分，页面据此说明原因。
 */
export type DailyCreditsCheck =
  | DailyCreditsResult
  | { status: 'cached' | 'ineligible' | 'claimed_elsewhere' }

/** KV 只避免近期重复检查，领取资格与额度始终由积分事务决定。 */
export async function checkDailyCredits({
  db,
  cache,
  user,
  session,
  enabled,
  now = new Date(),
}: {
  db: Database
  cache: KeyValueStore
  user: { id: string; emailVerified: boolean }
  session: { impersonatedBy?: string | null }
  enabled: boolean
  now?: Date
}): Promise<DailyCreditsCheck | null> {
  if (!enabled || session.impersonatedBy) return { status: 'disabled' }
  const key = `daily-credits:${user.id}:${now.toISOString().slice(0, 10)}:${user.emailVerified}`
  try {
    const cached = await cache.get(key)
    if (cached === 'unverified') return { status: 'unverified' }
    // 结果页解锁卡也走这里且先于 App 区：被别的账户领走时每次都返回原因，App 区才能说明为什么是 0
    if (cached === 'elsewhere') return { status: 'claimed_elsewhere' }
    if (cached === 'checked') return { status: 'cached' }
  } catch {
    log.warn('credits.daily.cache_read_failed', { userId: user.id })
  }

  let result: DailyCreditsCheck
  try {
    result = await grantDailyCredits({ db, userId: user.id, enabled: true, now })
    if (result.status === 'already_claimed') {
      const claim = await getDailyCreditsClaim({ db, userId: user.id, now })
      if (claim && !claim.own) result = { status: 'claimed_elsewhere' }
    }
  } catch (error) {
    // 业务拒绝短期缓存；未知故障留给下次真实访问重试，均不阻断 App。
    if (error instanceof AppError) {
      log.warn('credits.daily.ineligible', { userId: user.id, code: error.code })
      result = { status: 'ineligible' }
    } else {
      log.warn('credits.daily.check_failed', { userId: user.id })
      return null
    }
  }
  const checkedForDay =
    result.status === 'granted' ||
    result.status === 'already_claimed' ||
    result.status === 'claimed_elsewhere' ||
    result.status === 'monthly_limit'
  const nextDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
  try {
    const value =
      result.status === 'unverified'
        ? 'unverified'
        : result.status === 'claimed_elsewhere'
          ? 'elsewhere'
          : 'checked'
    await cache.put(key, value, {
      expirationTtl: checkedForDay
        ? Math.max(60, Math.ceil((nextDay - now.getTime()) / 1000))
        : 300,
    })
  } catch {
    log.warn('credits.daily.cache_write_failed', { userId: user.id })
  }
  return result
}
