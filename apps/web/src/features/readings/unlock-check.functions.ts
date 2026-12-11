import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { withAccountUser } from '../../server/middleware.ts'
import { isPlatformAdmin } from '../admin/guard.ts'
import { loadReadingOffer } from './offer.server.ts'
import type { ReadingOffer } from './readings.functions.ts'

// 单独成文件：仅由解锁卡（unlock-card.tsx）在已登录点击解锁前调用，不放到被路由 loader 引用的
// readings.functions.ts 中，避免增加首页脚本静态闭包。
/**
 * 已登录用户在解锁卡点击「解锁详批」前的强校验报价与余额核对：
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
