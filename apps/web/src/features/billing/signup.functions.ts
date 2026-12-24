import { createServerFn } from '@tanstack/react-start'
import { ACCOUNT_SWITCHED } from '@xuanxue/auth'
import { grantSignupBonus, hasSignupBonus } from '@xuanxue/billing'
import { z } from 'zod'
import { accountSwitched } from '../../server/account-user.ts'
import { withCredits } from '../../server/feature-gates.ts'
import { withSession } from '../../server/middleware.ts'
import { signupBonusConfig } from './signup-eligibility.ts'

/**
 * Identity and verification are resolved from the database, never from browser input.
 * accountUserId 只用来核对：页面加载时的用户与当前会话不一致（另一标签页换了账号）时不发放（@xuanxue/auth/account-user）。
 */
export const claimSignupBonus = createServerFn({ method: 'POST' })
  .middleware([withCredits, withSession])
  .validator(z.object({ accountUserId: z.string().min(1) }))
  .handler(async ({ context: { db, user }, data }) => {
    if (accountSwitched(user.id, data.accountUserId))
      return { status: 'account_switched' as const, code: ACCOUNT_SWITCHED }
    const config = await signupBonusConfig(db, user.id)
    const result = await grantSignupBonus({ db, userId: user.id, config })
    // 登录时的自动补发可能先一步给本账户发了：按到账回答，不说成「被同一邮箱的其他账户领走」
    if (result.status === 'already_claimed' && (await hasSignupBonus(db, user.id)))
      return { status: 'granted' as const, credits: config.signupBonusCredits }
    return result
  })
