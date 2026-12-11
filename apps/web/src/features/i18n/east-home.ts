import type { SitesConfig } from '../site/site.ts'
import { releasedSiteLocales } from './rollout.ts'

/**
 * 东方站的回退语言：东方站第一个已发布语言（繁体中文）。
 * 使用者 2026-11-20 网址规则：语言只由地址决定，不按浏览器语言或 Cookie 自动选择、不自动跳转。
 * 东方站无前缀地址是英文页面（`/`、英文工具页、认证页）；没有英文版本的无前缀旧地址 301 到这个语言
 * （site/gate.ts），应用区与登录跳转在语言无从判断时也回退到它。浏览器语言只用于客户端的切换提示
 * （locale-prompt.tsx），由访客点击切换。
 */
export function eastDefaultLocale(config: SitesConfig): string {
  return releasedSiteLocales('east', config)[0] ?? config.i18n.defaultLocale
}
