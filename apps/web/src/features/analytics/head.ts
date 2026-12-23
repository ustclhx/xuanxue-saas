import type { TemplateConfig } from '@xuanxue/config'
import { isSharePath, PVUV_SHARE_PATHS } from '@xuanxue/shared/route-path'
import { isAppAreaPath } from '../i18n/app-area.ts'
import type { ResolvedSite } from '../site/site.ts'
import { pvuvHeadScript } from './pvuv.ts'

const NOT_TRACKED = /^\/(?:admin|api)(?:\/|$)/

/** 多站内联配置的元素 id：track.ts 读取它选择 site，发布门禁 check-site-isolation 也按它校验。 */
export const PLAUSIBLE_CONFIG_ID = 'xuanxue-plausible'

export interface MultiSiteConfig {
  readonly sites: Readonly<Record<string, string>>
  /** 未登记访问域名的兜底 site，空串表示不统计 */
  readonly fallback: string
  readonly scriptUrl: string
}

function plausibleScript(plausible: {
  domain: string
  scriptUrl: string
  sites?: Readonly<Record<string, string>> | undefined
}) {
  if (!plausible.sites)
    return { src: plausible.scriptUrl, defer: true, 'data-domain': plausible.domain }
  // 预渲染 HTML 被所有访问域名共用，构建时不知道访客从哪个域名进来：只输出不执行的 JSON，
  // 由浏览器按 location.hostname 选择 site 后再插入脚本。转义 `<` 防止内容提前结束 script。
  const config: MultiSiteConfig = {
    sites: plausible.sites,
    fallback: plausible.domain,
    scriptUrl: plausible.scriptUrl,
  }
  return {
    type: 'application/json',
    id: PLAUSIBLE_CONFIG_ID,
    children: JSON.stringify(config).replaceAll('<', '\\u003c'),
  }
}

/**
 * 分享页的来源策略：整页离开或新标签打开链接时，浏览器只把域名当来源（`document.referrer`），下一页的统计脚本读不到令牌。
 * 从分享页站内跳走后换回全站默认值（security-headers.ts）；移除 meta 不会恢复策略，所以要写明。
 * 服务端函数请求按来源页判断语言，不受它影响（start.ts 单独指定）。
 */
export function shareReferrerMeta(pathname: string, sawSharePage: boolean) {
  if (isSharePath(pathname)) return [{ name: 'referrer', content: 'strict-origin' }]
  return sawSharePage ? [{ name: 'referrer', content: 'strict-origin-when-cross-origin' }] : []
}

/**
 * Cloudflare 脚本的守门代码，紧跟在它前面同步执行。脚本（2026-12-23 核对 beacon.min.js 2026.10.1）启动时把标签里的配置写进
 * `window.__cfBeacon` 再读回，每次上报前也都读它，读不到就不启动、不上报；官方没有停用接口。这里接管这个变量：
 * 地址在分享页，或文档到过分享页，就读不到。因此脚本不论还在下载、已启动，还是页面尚未水合就后退，都同时停住，
 * 等分享页整页重载（track.ts 的 reloadSharePage）。水合前没有应用代码可用，所以分享前缀在这里按归一化后的路径再比一次，
 * 与 isSharePath 的一致性由 head.test.ts 逐个写法核对。再次执行（路由重插）时保留第一次的状态。
 */
export function cloudflareGuardScript(): string {
  const names = PVUV_SHARE_PATHS.map((path) => path.slice(1)).join('|')
  return `(function(w,k,v,b){if(k in w)return;function c(){for(var p=location.pathname,i=0;i<9;i++)p=p.replace(/%([2-7][0-9a-f])/gi,function(m,h){return String.fromCharCode(parseInt(h,16))});return b=b||w.__sawSharePage||/^[/\\\\]*([a-z]{2,3}(-[a-z0-9]{2,8})?[/\\\\]+)?(${names})([/\\\\]|$)/i.test(p)}addEventListener('popstate',c);Object.defineProperty(w,k,{get:function(){return c()?void 0:v},set:function(x){v=x}})})(window,'__cfBeacon')`
}

/**
 * Cloudflare Web Analytics 只放在公开页面；按站点使用各自的公开 token，未配置时不输出脚本。
 * 未登记的 Host（workers.dev 预览）不统计，避免预览流量混入正式站点。
 * 它自己读取地址、没有脱敏钩子，而分享页的令牌在路径里：到过分享页的文档此后全程不输出，站内跳到别的页面也不补上。
 * 输出过脚本的文档后来回到分享页的，由 {@link cloudflareGuardScript} 当场停住，再整页重载。
 * Plausible 负责产品漏斗，应用区也要加载，但不进入后台与接口路径；多站时由映射按访问域名选择 site。
 * pvuv 只在公开、非敏感页面输出配置（pvuv.ts），由浏览器按访问域名选 site 后插入 f.js；未配置时不输出任何内容。
 */
export function analyticsHeadScripts(
  pathname: string,
  site: ResolvedSite,
  config: TemplateConfig,
  plausible?: {
    domain: string
    scriptUrl: string
    sites?: Readonly<Record<string, string>> | undefined
  } | null,
  pvuv?: { fallback: string; sites: Readonly<Record<string, string>> } | null,
  /** pvuv 按访客实际地址判断（page-path.isomorphic.ts），不给时同 pathname */
  pvuvPathname = pathname,
  /** 这份文档到过分享页（page-path.isomorphic.ts），不给时按 pathname 判断 */
  sawSharePage = isSharePath(pathname),
) {
  const token = (config.sites[site.id].analyticsToken ?? config.analytics.cloudflareToken).trim()
  return [
    ...(plausible && !NOT_TRACKED.test(pathname) ? [plausibleScript(plausible)] : []),
    ...(!site.known || isAppAreaPath(pathname) || sawSharePage || !token
      ? []
      : [
          { children: cloudflareGuardScript() },
          {
            src: 'https://static.cloudflareinsights.com/beacon.min.js',
            defer: true,
            // 自动 SPA 监听会跨到后台路径；这里只统计公开页面的文档加载。
            'data-cf-beacon': JSON.stringify({ token, spa: false }),
          },
        ]),
    ...pvuvHeadScript(pvuvPathname, pvuv),
  ]
}
