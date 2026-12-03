import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { log } from '@xuanxue/shared/log'
import { z } from 'zod'
import { getWebRuntime } from '../../server/runtime.ts'
import { templateConfig } from '../../server/template-config.ts'
import { readRequestSession } from '../i18n/session.server.ts'
import { safeReturnPath } from '../site/return-path.ts'
import { loadReadingAvailability } from './availability.ts'
import { readingDefinition, readingEvalPassed } from './catalog.ts'
import { publicAvailabilityDeps } from './public-deps.server.ts'
import { newAccountSignupBonus } from './signup-offer.ts'
import { unlockTokenFromUrl, verifyUnlockToken } from './unlock.ts'

// 单独成文件：登录 / 注册页的路由加载函数在首页入口的静态闭包里，只引用这一个接口的客户端存根，
// 不把 readings.functions.ts 的全部详批接口带进首页脚本（首页脚本预算）。

/** 本请求是否已登录；会话无效或读取失败按未登录 */
async function hasRequestSession(): Promise<boolean> {
  const { db, auth } = getWebRuntime()
  try {
    await readRequestSession({ auth, db, headers: getRequest().headers })
    return true
  } catch {
    return false
  }
}

/** 从详批解锁进入登录 / 注册页时的上下文：哪种详批、当前价格与新注册赠送 */
export interface UnlockSignIn {
  readonly kind: string
  readonly credits: number
  readonly signupBonus: number
}

/**
 * 登录 / 注册页的 `redirect` 带有效的详批解锁令牌时返回上下文（openspec unlock-login-funnel 决策 3）：
 * 服务端验签、排除「问 AI」签发的令牌、详批须在本语言对访客开放并取运行时价格。
 * 任何一步不满足或读取失败都返回 null，登录页按原样显示，不因此不可用。
 */
export const getUnlockSignIn = createServerFn({ method: 'GET' })
  .validator(z.object({ redirect: z.string().max(2048), locale: z.string().min(2).max(35) }))
  .handler(async ({ data }): Promise<UnlockSignIn | null> => {
    if (!templateConfig.billing.enabled || !templateConfig.ai.text.enabled) return null
    const redirect = safeReturnPath(data.redirect, templateConfig.i18n.locales)
    const token = redirect ? unlockTokenFromUrl(redirect) : null
    if (!token) return null
    try {
      const payload = await verifyUnlockToken(getWebRuntime().config.BETTER_AUTH_SECRET, token)
      if (!payload || payload.intent === 'chat') return null
      const definition = readingDefinition(payload.kind, data.locale)
      if (!definition || !readingEvalPassed(definition.kind, data.locale)) return null
      // 免费说明只给未登录访客：已登录（含重开旧的解锁登录链接）按普通登录页显示，
      // 也不走解锁卡报价（报价会为已登录访客领取当天每日积分）
      if (await hasRequestSession()) return null
      const status = await loadReadingAvailability(publicAvailabilityDeps(), definition.kind)
      if (!status.available) return null
      return {
        kind: definition.kind,
        credits: status.config.credits,
        signupBonus: newAccountSignupBonus(),
      }
    } catch (error) {
      log.warn('readings.unlock_sign_in_failed', { error })
      return null
    }
  })
