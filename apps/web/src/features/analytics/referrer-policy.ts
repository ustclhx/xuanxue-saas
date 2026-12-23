import { isTokenAddress } from '@xuanxue/shared/route-path'

/**
 * 来源策略：地址里带令牌时（分享页、重置密码、邀请、解锁回跳等，判定见 isTokenAddress）只把域名当来源，其余沿用全站默认。
 * 统计脚本自己读 `document.referrer`，默认策略下从这些页面整页离开、新标签打开链接或重载，下一页读到的就是带令牌的完整地址。
 *
 * - 打开页面：服务端按访客请求的地址写响应头（server.ts），服务端渲染页、预渲染页与水合前的点击都由它覆盖；
 * - 之后的站内跳转：浏览器跟着地址栏改 `<meta name="referrer">`（{@link installReferrerPolicy}），
 *   水合之前的后退由内联脚本先收紧（{@link referrerPolicyHeadScript}）。
 *
 * 同源请求若要靠来源页判断（服务端函数的页面语言、注册的解锁入口），由发起处单独指定完整来源（start.ts、auth-client.ts）。
 */
export const DEFAULT_REFERRER_POLICY = 'strict-origin-when-cross-origin'
const TOKEN_REFERRER_POLICY = 'strict-origin'
const META_ID = 'token-referrer-policy'

type PolicyWindow = Window & { __referrerPolicy?: true }

export function referrerPolicy(address: { pathname: string; search: string }): string {
  return isTokenAddress(address.pathname, address.search)
    ? TOKEN_REFERRER_POLICY
    : DEFAULT_REFERRER_POLICY
}

let seen = false

/** 文档第一次到带令牌的地址时在 window 上派发：已启动的可选脚本（Clarity、PostHog）据此当场停下，只变查询参数也算 */
export const TOKEN_ADDRESS_EVENT = 'token-address'

/** 这份文档（一次整页加载）到过带令牌的地址：自己读地址的可选脚本（Clarity、PostHog）之后都不再启动。 */
export const documentSawTokenAddress = () =>
  seen || referrerPolicy(window.location) === TOKEN_REFERRER_POLICY

/**
 * 在路由与统计脚本之前安装一次（client.tsx）。直接接在 History 接口上，地址栏一变就同步改好：
 * 路由的 head 要等下一页数据加载完才更新，其间整页离开或重载仍会带出令牌。
 * 从带令牌的地址跳走后要写明默认值：移除 meta 不会恢复策略。
 */
export function installReferrerPolicy() {
  const sync = () => {
    const policy = referrerPolicy(window.location)
    const first = !seen && policy === TOKEN_REFERRER_POLICY
    seen ||= first
    let meta = document.getElementById(META_ID) as HTMLMetaElement | null
    if (!meta) {
      // 没到过带令牌的地址：响应头就是默认值，不用写。不能拿此刻的地址推断响应头：后退可能发生在接手之前
      if (!seen) return
      meta = document.createElement('meta')
      meta.id = META_ID
      meta.name = 'referrer'
      document.head.appendChild(meta)
    }
    meta.content = policy
    // 来源收紧之后再派发：Clarity 会整页重载
    if (first) window.dispatchEvent(new Event(TOKEN_ADDRESS_EVENT))
  }
  for (const method of ['pushState', 'replaceState'] as const) {
    const change = window.history[method]
    window.history[method] = function (...args) {
      change.apply(this, args)
      sync()
    }
  }
  window.addEventListener('popstate', sync)
  ;(window as PolicyWindow).__referrerPolicy = true
  sync()
}

/**
 * 水合之前没有应用代码可用，而刷新后后退会在同一份文档里回到带令牌的地址：地址一变就先收紧，不判断是哪一页，
 * 样式表还在下载时脚本不执行，其间的后退收不到事件，所以执行时先和打开时的地址比一次。
 * 由 {@link installReferrerPolicy} 接手后按地址恢复。
 */
export function referrerPolicyHeadScript(): string {
  return `(function(){function f(){if(window.__referrerPolicy)return;var d=document,m=d.getElementById('${META_ID}')||d.head.appendChild(d.createElement('meta'));m.id='${META_ID}';m.name='referrer';m.content='${TOKEN_REFERRER_POLICY}'}addEventListener('popstate',f);var n=performance.getEntriesByType('navigation')[0];if(n&&n.name.split('#')[0]!=location.href.split('#')[0])f()})()`
}
