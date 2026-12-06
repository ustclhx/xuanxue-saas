import { getOAuthState } from 'better-auth/api'
import { templateConfig } from '../../server/template-config.ts'
import { ownsLocale } from './request.server.ts'
import { signupPageLocale } from './signup-locale.ts'

/**
 * 本次注册的入口语言（signup-locale.ts）。发起页的来源与 unlock-entry.server.ts 相同：
 * Google 回调读 OAuth state（`errorURL` 是发起登录的注册 / 登录页，`callbackURL` 是登录后去处）；
 * 邮箱密码注册与邮箱验证码登录从注册 / 登录页发起，同源 Referer 是该页地址。不新增 Cookie。
 * 注册请求自带的语言（`explicit`）同样只认本站已开放的语言。
 */
export async function signupLocale(
  requestUrl: string | undefined,
  headers: Headers | undefined,
  explicit?: string | undefined,
): Promise<string | undefined> {
  if (!requestUrl) return undefined
  const state = await oauthState()
  return signupPageLocale({
    requestUrl,
    explicit,
    pages: [state?.errorURL, state?.callbackURL, headers?.get('referer')],
    config: templateConfig,
    owns: ownsLocale,
  })
}

async function oauthState() {
  try {
    return await getOAuthState()
  } catch {
    // 非 OAuth 请求没有该请求级状态
    return null
  }
}
