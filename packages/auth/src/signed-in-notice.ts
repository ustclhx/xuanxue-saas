import type { BetterAuthPlugin } from 'better-auth'
import { createAuthMiddleware } from 'better-auth/api'
import { TWO_FACTOR_SIGN_IN_PATHS } from './protection.ts'

/** 会建立登录状态的接口；模拟登录、切换空间、改资料等也会写会话 Cookie，不算登录 */
const SIGN_IN_PATH = /^\/(?:(?:sign-in|sign-up|callback)\/.|magic-link\/verify$|verify-email$)/
const TWO_FACTOR = new Set<string>(TWO_FACTOR_SIGN_IN_PATHS)

/** 登录成功时通知一次。必须注册在 twoFactor 之后：密码通过、等待第二步时会话已撤回（newSession 为 null）。 */
export function signedInNotice(
  notify: (user: { readonly id: string; readonly createdAt: Date }) => void,
) {
  return {
    id: 'signed-in-notice',
    hooks: {
      after: [
        {
          matcher: (ctx) => SIGN_IN_PATH.test(ctx.path ?? '') || TWO_FACTOR.has(ctx.path ?? ''),
          handler: createAuthMiddleware(async (ctx) => {
            const user = ctx.context.newSession?.user
            if (user) notify({ id: user.id, createdAt: new Date(user.createdAt) })
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin
}
