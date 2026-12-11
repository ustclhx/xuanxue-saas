import { createServerFn } from '@tanstack/react-start'
import { getRequest, setResponseStatus } from '@tanstack/react-start/server'
import { AppError } from '@xuanxue/shared'
import { z } from 'zod'
import { withAccountUser } from '../../server/middleware.ts'
import { getWebRuntime } from '../../server/runtime.ts'
import { isPlatformAdmin } from '../admin/guard.ts'
import { readRequestSession } from '../i18n/session.server.ts'
import { loadReadingOffer } from './offer.server.ts'
import type { ReadingOffer } from './readings.functions.ts'

// 单独成文件：仅由解锁卡（unlock-card.tsx）在点击解锁与支付回跳核对时调用，不放到被路由 loader 引用的
// readings.functions.ts 中，避免增加首页脚本静态闭包。
/**
 * 已登录用户在解锁卡点击「解锁详批」及支付回跳轮询前的强校验报价与余额核对：
 * 挂 `[withAccountUser]`（含 `withSession`），换号返 409 `ACCOUNT_SWITCHED`、过期返 401、封禁返 403，
 * 仅校验通过后才为该账号检查每日积分与最新余额，杜绝换号后替新账号领每日积分或泄露新账号余额。
 */
export const checkReadingOffer = createServerFn({ method: 'POST' })
  .middleware([withAccountUser])
  .validator(
    z.object({
      kind: z.string().min(1).max(64),
      locale: z.string().min(2).max(35),
      accountUserId: z.string().min(1),
      bonusReason: z.boolean().optional(),
    }),
  )
  .handler(
    ({ context, data }): Promise<ReadingOffer> =>
      loadReadingOffer(data, {
        session: { user: context.user, session: context.session },
        adminPreview: isPlatformAdmin(context.user.role),
      }),
  )

export type GuestUnlockCheck =
  | { readonly status: 'guest' }
  | { readonly status: 'account_switched' }
  | { readonly status: 'banned' }

/**
 * 访客解锁卡点击解锁前的纯会话核对：
 * 在查余额与领每日积分之前先确认当前 Cookie 是否仍为未登录，绝不调用 `checkDailyCredits` 或查余额。
 * - 未登录（401）：返回 `guest`，供前端继续走真访客登录漏斗；
 * - 已封禁（403）：设 403 并返回 `banned`，供前端留页提示封禁；
 * - 已有有效登录会话（中途在另一标签页登了账号）：设 409 并返回 `account_switched`，供前端留页提示刷新。
 */
export const checkGuestUnlock = createServerFn({ method: 'POST' }).handler(
  async (): Promise<GuestUnlockCheck> => {
    const { auth, db } = getWebRuntime()
    try {
      await readRequestSession({ auth, db, headers: getRequest().headers })
    } catch (error) {
      if (error instanceof AppError) {
        if (error.status === 401) return { status: 'guest' }
        if (error.status === 403) {
          setResponseStatus(403)
          return { status: 'banned' }
        }
      }
      throw error
    }
    setResponseStatus(409)
    return { status: 'account_switched' }
  },
)
