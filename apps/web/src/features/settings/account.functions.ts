import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { listDeletionRefundReminders } from '@xuanxue/billing'
import { supportEmail } from '@xuanxue/config'
import { AppError } from '@xuanxue/shared'
import { log } from '@xuanxue/shared/log'
import { getLocale } from '../../paraglide/runtime.js'
import { loginRedirect } from '../../server/login-redirect.server.ts'
import { getWebRuntime } from '../../server/runtime.ts'
import { templateConfig } from '../../server/template-config.ts'
import { viewerForUser } from '../../server/workspace-data.ts'
import { signupBonusConfig, signupBonusState } from '../billing/signup-eligibility.ts'
import { settleRecentSignIn } from '../billing/signup-settle.server.ts'
import { readRequestSession } from '../i18n/session.server.ts'
import { loadAccount } from './account.ts'

/**
 * 设置页数据：会话与封禁状态以数据库为准（requireFreshSession），未登录或已失效时跳转登录页。
 * 修改操作直接调用 Better Auth 的接口（/api/auth/*），其中修改密码、两步验证同样按数据库实时校验。
 */
export const getAccount = createServerFn({ method: 'GET' }).handler(async () => {
  const { db, auth, cache, background } = getWebRuntime()
  try {
    const fresh = await readRequestSession({ auth, db, headers: getRequest().headers })
    const { arrival } = await settleRecentSignIn({ db, cache, background, fresh })
    const { user } = fresh
    const reminders = templateConfig.billing.enabled
      ? await listDeletionRefundReminders(
          { db, actorUserId: user.id, workspaceIds: [user.id] },
          templateConfig.billing.refundWindowDays,
        )
      : { eligiblePaymentIds: [], pendingRequests: [] }
    const personal = await db.query.organization.findFirst({
      where: (o, { eq }) => eq(o.id, user.id),
      columns: { slug: true },
    })
    // 页头访客信息只用于服务端首帧直出：查询失败不拖垮账户设置页，交由页头水合后在客户端回读
    const viewer = await viewerForUser(db, user).catch((error: unknown) => {
      log.warn('account.viewer_load_failed', { error })
      return undefined
    })
    return {
      viewer,
      deletionRefunds: {
        eligibleCount: reminders.eligiblePaymentIds.length,
        pendingCount: reminders.pendingRequests.length,
        billingHref: personal ? `/app/${personal.slug}/billing` : '/app',
      },
      ...(await loadAccount(db, user, templateConfig)),
      supportEmail: supportEmail(templateConfig, getLocale()),
      // 「版本 B」只送新用户：决策日前注册的账户不显示领取入口；本账户已领到时显示「已到账」，
      // 新账户拿不到时直接写原因，两者都不给领取按钮
      ...(await signupBonusState(db, user.id).then(
        ({ credits, granted, reason }) => ({
          signupBonusCredits: credits,
          signupBonusGranted: granted,
          signupBonusReason: reason,
          /** 刚登录、赠送还在发：页面显示等待，不显示领取按钮 */
          signupBonusPending: arrival === 'pending' && !granted,
        }),
        async (error: unknown) => {
          // 原因读取失败按原样显示领取入口
          log.warn('account.signup_bonus_reason_failed', { error })
          return {
            signupBonusCredits: (await signupBonusConfig(db, user.id)).signupBonusCredits,
            signupBonusGranted: false,
            signupBonusReason: null,
            signupBonusPending: arrival === 'pending',
          }
        },
      )),
    }
  } catch (error) {
    if (error instanceof AppError) throw loginRedirect('/account')
    throw error
  }
})
