import { baseLocale, isLocale, type Locale, locales } from '../../paraglide/runtime.js'
import type { AppLocale } from './locales.ts'

// 项目用例需要特定站点的语言。只接受已编译的语言，漏配时指出具体语言，不能换成默认语言让断言通过。
export function testLocale(locale: AppLocale): Locale {
  if (!isLocale(locale))
    throw new Error(`用例需要编译 ${locale}，请检查 i18n.locales 和文案生成结果`)
  return locale
}

// 明确返回 boolean，避免单语言副本把非默认语言推断成 never。关闭多语言时只编译默认语言。
export const otherLocale = locales.find((locale): boolean => locale !== baseLocale)

// 页面语言、另一标签页改写 Cookie 后的语言、预期登录地址。单语言仍验证提示与回跳。
export const LANGUAGE_PAIRS: readonly (readonly [page: Locale, other: Locale, login: string])[] =
  otherLocale
    ? [
        [baseLocale, otherLocale, '/login'],
        [otherLocale, baseLocale, `/${otherLocale.toLowerCase()}/login`],
      ]
    : [[baseLocale, baseLocale, '/login']]
