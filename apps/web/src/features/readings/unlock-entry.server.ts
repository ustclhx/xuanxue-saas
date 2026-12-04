import { getOAuthState } from 'better-auth/api'
import { unlockTokenFromUrl, verifyUnlockToken } from './unlock.ts'

/**
 * `sign_up` 的漏斗入口（openspec unlock-login-funnel 决策 7）：本次注册的回跳地址带有效的详批解锁令牌时为 `unlock`。
 * Google 回调读 Better Auth 解析出的 OAuth state（`callbackURL` 即登录页传入的回跳地址）；
 * 邮箱验证码与密码注册从登录 / 注册页发起，同源 Referer 是带 `redirect` 的完整页面地址。
 * 令牌经服务端验签，伪造或过期的不计；「问 AI」签发的令牌不计。不新增 Cookie。
 */
export async function unlockSignupEntry(
  secret: string,
  headers: Headers | undefined,
): Promise<'unlock' | undefined> {
  const token = unlockTokenFromUrl(await oauthCallbackURL()) ?? sameOriginReferer(headers)
  if (!token) return undefined
  const payload = await verifyUnlockToken(secret, token)
  return payload && payload.intent !== 'chat' ? 'unlock' : undefined
}

async function oauthCallbackURL(): Promise<string | null> {
  try {
    return (await getOAuthState())?.callbackURL ?? null
  } catch {
    // 非 OAuth 请求没有该请求级状态
    return null
  }
}

function sameOriginReferer(headers: Headers | undefined): string | null {
  const referer = headers?.get('referer')
  const host = headers?.get('host')
  if (!referer || !host) return null
  try {
    return new URL(referer).host === host ? unlockTokenFromUrl(referer) : null
  } catch {
    return null
  }
}
