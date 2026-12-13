import type { SiteId } from '@xuanxue/config'
import { THEME_STORAGE_KEY } from '@xuanxue/ui'
import eastEnFonts from '../../styles/fonts/east-en.css?url'
import eastKoFonts from '../../styles/fonts/east-ko.css?url'
import eastZhHansFonts from '../../styles/fonts/east-zh-hans.css?url'
import eastZhHantFonts from '../../styles/fonts/east-zh-hant.css?url'
import westFonts from '../../styles/fonts/west.css?url'

/**
 * 两站主题（docs/design/visual-system.md）：token 在 styles/brand.css 中按 <html data-site> 切换。
 * 字体自托管（@fontsource，unicode-range 分片、font-display: swap），不请求外部字体服务；
 * 每个站点 / 语言一张独立样式表，只引入本站本语言需要的字体，CJK 正文用系统字体栈。
 */
export function siteFontHref(site: SiteId, locale: string): string | null {
  if (site === 'west') return westFonts
  // 日语页第一期不加载网页字体（add-locales-eu-ja 决策 11）：标题与正文都用系统日文字体（brand.css :lang(ja)），
  // 避免繁中字形与内联大量分片声明
  if (locale === 'ja') return null
  if (locale === 'en') return eastEnFonts
  if (locale === 'ko') return eastKoFonts
  // 简中页用 Noto Sans SC：TC 缺一部分简体字形（使用者 2026-11-19 确认）
  return locale === 'zh-Hans' ? eastZhHansFonts : eastZhHantFonts
}

/** 站点图标（public/images/favicon-<site>.*）：与页头标志一致；/favicon.ico 由同名路由按 Host 指向对应站点 */
export function siteIconLinks(site: SiteId) {
  return [
    { rel: 'icon', href: `/images/favicon-${site}.svg`, type: 'image/svg+xml' },
    { rel: 'icon', href: `/images/favicon-${site}-32.png`, sizes: '32x32', type: 'image/png' },
  ]
}

/**
 * 字体样式表不阻塞首屏（性能审计：繁中字体 CSS 约 260KB）：<head> 内脚本插入 <link>，
 * 字体到达前用 brand.css 中度量匹配的本机 fallback。换语言是整页导航，只需在首次加载时插入一次。
 * 路由水合时可能再次执行整段脚本，在实际插入时按文档内的链接去重，覆盖两次执行都在等首帧的情况。
 * 未启用脚本时不加载站点字体，页面保持系统字体，属可接受的降级。
 *
 * 插入时机推迟到首次内容绘制（FCP）之后（redesign-home-chart-visuals 10.1 复测）：立即插入时，
 * 字体 CSS 与首屏用到的数十个 CJK 分片（简繁首页约 1.4MB）常在首帧之前下载完，
 * 与首屏 HTML、入口脚本争带宽并推迟首帧，LCP 波动到 9–17 秒。首屏 LCP 元素是系统字体正文，
 * 不依赖站点字体；标题字体在 FCP 后开始下载、按 font-display: swap 替换，度量匹配的 fallback 使替换无位移。
 * 浏览器不支持 paint 计时（或页面在后台、迟迟不绘制）时，load 事件或 3 秒后兜底插入。
 */
export function siteFontScript(site: SiteId, locale: string): string {
  const source = siteFontHref(site, locale)
  if (source === null) return ''
  const href = JSON.stringify(source)
  return `(function(){function a(){if(document.getElementById('site-font'))return;var l=document.createElement('link');l.id='site-font';l.rel='stylesheet';l.href=${href};document.head.appendChild(l)}try{new PerformanceObserver(function(s){if(s.getEntriesByName('first-contentful-paint').length)setTimeout(a,0)}).observe({type:'paint',buffered:true})}catch(e){addEventListener('load',a)}setTimeout(a,3000)})()`
}

/**
 * 根布局 head 用的字体脚本条目：没有站点字体的语言（日语）不输出条目，而不是输出空脚本。
 * 路由按内容去重 head 脚本：客户端的页头菜单脚本也是空串（header-menu-script.ts），两个空脚本在客户端合并成一个，
 * 服务端却输出两个，后面的统计配置脚本错位，水合报 #418、正文重新渲染（生产日语页，统计配置只在正式域名输出）。
 */
export function siteFontHeadScripts(site: SiteId, locale: string): { children: string }[] {
  const script = siteFontScript(site, locale)
  return script ? [{ children: script }] : []
}

/** 记录「已写入过站点默认主题」的存储键：访客之后改选「跟随系统」（模板会删掉主题键）时不再写回默认值 */
export const SITE_THEME_DEFAULT_MARK = 'theme-site-default'

/**
 * 站点默认主题（openspec refresh-visual-system-warm design.md D3、OQ1）：必须排在模板 themeInitScript 之前执行。
 * 西方站的访客第一次到访、还没有保存过主题选择时，把选择写为浅色，使首帧与水合后都是浅色，不跟随系统；
 * 模板把「没有保存的选择」一律当作跟随系统（首帧脚本与水合后的 useTheme 都如此），因此用写入默认值而不是
 * 只改 <html> 类名，否则系统为深色的访客会在水合后被切回深色。只写一次：访客之后选深色或跟随系统都照常生效。
 * 存储不可用时不处理，按模板的跟随系统降级。东方站不写入，沿用模板默认（跟随系统）。
 */
export function siteThemeScript(storageKey: string = THEME_STORAGE_KEY): string {
  const key = JSON.stringify(storageKey)
  const mark = JSON.stringify(SITE_THEME_DEFAULT_MARK)
  return `(function(){try{if(document.documentElement.getAttribute('data-site')==='west'&&!localStorage.getItem(${key})&&!localStorage.getItem(${mark})){localStorage.setItem(${key},'light');localStorage.setItem(${mark},'1')}}catch(e){}})()`
}

/** 站点语言入口的自称（语言切换链接使用，不随界面语言翻译） */
export const LOCALE_AUTONYMS: Record<string, string> = {
  en: 'English',
  'zh-Hant': '繁體中文',
  'zh-Hans': '简体中文',
  ko: '한국어',
  // 第一至三期新语言（openspec add-locales-eu-ja tasks 1.8）
  ja: '日本語',
  es: 'Español',
  'pt-BR': 'Português (Brasil)',
  fr: 'Français',
  de: 'Deutsch',
  it: 'Italiano',
}
