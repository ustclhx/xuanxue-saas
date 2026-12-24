import { readCookie } from '@xuanxue/shared/analytics'
import { templateConfig } from '../../server/template-config.ts'
import { loginLocation } from '../i18n/auth-locale.ts'

/** Paraglide 语言 Cookie 的名称；后台代码不能引用站点文案运行时（scripts/check-admin-copy.mjs），由测试核对一致 */
export const SITE_LOCALE_COOKIE = 'PARAGLIDE_LOCALE'

/**
 * 后台退出后的登录页地址：账号保存的语言 → 本站有效的语言 Cookie → 本站回退语言。
 * 后台界面语言（固定中英文）不参与。由服务端算好，随管理员信息返回。
 */
export function adminSignInHref(request: Request, savedLocale: string | null | undefined): string {
  return loginLocation({
    requestUrl: request.url,
    pageLocale: savedLocale ?? null,
    cookieLocale: readCookie(request.headers.get('cookie'), SITE_LOCALE_COOKIE) ?? undefined,
    currentLocale: templateConfig.i18n.defaultLocale,
    config: templateConfig,
  })
}
