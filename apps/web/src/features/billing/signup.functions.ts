import { createServerFn } from '@tanstack/react-start'
import { ACCOUNT_SWITCHED } from '@xuanxue/auth'
import { grantSignupBonus } from '@xuanxue/billing'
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
  .handler(async ({ context, data }) =>
    accountSwitched(context.user.id, data.accountUserId)
      ? { status: 'account_switched' as const, code: ACCOUNT_SWITCHED }
      : grantSignupBonus({
          db: context.db,
          userId: context.user.id,
          config: await signupBonusConfig(context.db, context.user.id),
        }),
  )
