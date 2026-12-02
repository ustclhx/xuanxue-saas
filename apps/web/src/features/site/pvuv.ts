import { SITE_IDS, type SiteId } from '@xuanxue/config'
import { templateConfig } from '../../server/template-config.ts'
import { pvuvExclude, pvuvPathAllowed } from './pvuv-url.ts'
import type { SitesConfig } from './site.ts'

/**
 * pvuv.ai 站点统计（项目自有，不在模板 analytics/head.ts 内改动）：两站在 pvuv 后台是两个独立 site，
 * 各用自己的公开 site id；某站置空串即不加载脚本、不转发事件。
 */
export const PVUV_SITE_IDS: Readonly<Record<SiteId, string>> = {
  west: '9WXDSwET',
  east: 'jphDLWjj',
}

type PvuvIds = Readonly<Record<SiteId, string>>
export type HostsConfig = Pick<SitesConfig, 'sites'>

/** CSP 放行的脚本来源与上报端点（security-headers.ts 引用） */
export const PVUV_SCRIPT_ORIGIN = 'https://www.pvuv.ai'
export const PVUV_API_ORIGIN = 'https://in.pvuv.ai'
export const PVUV_SCRIPT_ID = 'xuanxue-pvuv'

const locales = (): readonly string[] => templateConfig.i18n.locales

/**
 * 地址里带一次性令牌或回跳参数的公开页（认证页与分享页，含语言前缀；清单见 pvuv-url.ts）与应用区：
 * 不加载 f.js、不转发自定义事件。地址本身仍可能作为 referrer 出现，由传输闸改写（pvuv-rewrite.ts）。
 */
export function isPvuvSensitivePath(pathname: string): boolean {
  return !pvuvPathAllowed(pathname, locales())
}

/**
 * 脚本默认监听 pushState：从公开页客户端跳进应用区或敏感页后仍在运行，
 * 用 f.js 的 data-exclude 让这些路径不上报页面浏览（规则见 pvuv-url.ts pvuvExclude）。
 */
export function pvuvExcludeAttribute(): string {
  return pvuvExclude(locales())
}

/**
 * 访问域名对应的 pvuv site id：只认注册表中的正式域名。`<站点>.localhost` 虽是已登记站点，
 * 但属本地开发与 e2e，不应向 pvuv 写入流量，因此与 workers.dev 预览一样返回空串。
 */
export function pvuvSiteId(
  hostname: string,
  config: HostsConfig = templateConfig,
  ids: PvuvIds = PVUV_SITE_IDS,
): string {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  const site = SITE_IDS.find((id) => config.sites[id].hosts.includes(host))
  return site ? ids[site].trim() : ''
}

let loading: Promise<boolean> | null = null

/**
 * 客户端加载 f.js（由 ProductAnalytics 在每次路由变化后调用，只插入一次）：
 * 正式域名、公开且不敏感的页面才加载。传输闸与改写规则在单独的分包（pvuv-loader.ts），按需加载，
 * 不计入首页包；分包先安装传输闸再插入脚本——f.js 的每个事件都带完整地址，只能在发送前改写。
 * 与此前的 head 加载器一致，不按 DNT / GPC 决定是否加载（隐私政策「Cookie」一节如此说明；产品事件仍受其约束）。
 * 从应用区或敏感页落地时不加载；之后客户端跳到普通公开页才加载，此时地址已不含令牌。
 */
export function startPvuv(
  pathname: string,
  config: HostsConfig = templateConfig,
  ids: PvuvIds = PVUV_SITE_IDS,
): Promise<boolean> {
  if (typeof window === 'undefined' || document.getElementById(PVUV_SCRIPT_ID))
    return Promise.resolve(false)
  if (loading) return loading.then(() => false)
  if (
    !pvuvPathAllowed(pathname, locales()) ||
    !pvuvPathAllowed(window.location.pathname, locales())
  )
    return Promise.resolve(false)
  const id = pvuvSiteId(window.location.hostname, config, ids)
  if (!id) return Promise.resolve(false)
  loading = import('./pvuv-loader.ts')
    .then(({ loadPvuvScript }) => {
      const inserted = loadPvuvScript(id, config)
      // 传输闸没装好、未插入时清空状态，下次路由变化时重试
      if (!inserted) loading = null
      return inserted
    })
    .catch(() => {
      // 分包加载失败（网络抖动、发版后旧分包失效）或传输闸安装抛错：下次路由变化时重试
      loading = null
      return false
    })
  return loading
}

type PvuvQueue = ((...args: unknown[]) => void) & { q?: unknown[][] }

const MAX_QUEUED = 100
// f.js 自行产生或保留的事件名，自定义事件使用时会被忽略
const RESERVED = new Set(['pageview', 'page_view', 'page_leave', 'outbound_click', 'identify'])

/**
 * 把客户端产品事件同步给 pvuv（由 analytics/track.ts 在 DNT / GPC 与提供方门禁之后调用）。
 * 只在 pvuv 会加载的页面发送：正式域名、非应用区且非敏感页（isPvuvSensitivePath）；f.js 对自定义事件
 * 不检查 data-exclude，这里必须自己挡住。属性里的地址类值（如 landing_path）在发送时由传输闸改写。
 * 脚本加载前进入 window.pvuv.q，f.js 加载后按序回放；队列限长，
 * 页面未加载 f.js（落地在应用区后客户端跳到公开页）时多余事件丢弃。从不调用 identify，不向第三方发送用户 id。
 */
export function sendPvuvEvent(
  name: string,
  props: object,
  config: HostsConfig = templateConfig,
  ids: PvuvIds = PVUV_SITE_IDS,
) {
  if (typeof window === 'undefined' || RESERVED.has(name)) return
  if (
    !pvuvPathAllowed(window.location.pathname, locales()) ||
    !pvuvSiteId(window.location.hostname, config, ids)
  )
    return
  const target = window as Window & { pvuv?: PvuvQueue }
  const pvuv: PvuvQueue =
    target.pvuv ??
    Object.assign(
      (...args: unknown[]) => {
        pvuv.q = pvuv.q ?? []
        if (pvuv.q.length < MAX_QUEUED) pvuv.q.push(args)
      },
      { q: [] as unknown[][] },
    )
  target.pvuv = pvuv
  pvuv('event', name.slice(0, 64), { ...props })
}
