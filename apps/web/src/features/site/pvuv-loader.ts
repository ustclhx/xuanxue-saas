import { SITE_IDS } from '@xuanxue/config'
import { templateConfig } from '../../server/template-config.ts'
import { APP_AREA_PREFIXES } from '../i18n/app-area.ts'
import {
  type HostsConfig,
  PVUV_API_ORIGIN,
  PVUV_SCRIPT_ID,
  PVUV_SCRIPT_ORIGIN,
  pvuvExcludeAttribute,
} from './pvuv.ts'
import { PVUV_URL_FIELDS, rewritePvuvReport } from './pvuv-rewrite.ts'
import {
  installPvuvTransportGuard,
  pvuvTransportGuardActive,
  recordPvuvDrop,
} from './pvuv-transport.ts'

/**
 * pvuv 加载分包（由 pvuv.ts startPvuv 按需导入，不进首页包）：先安装传输闸，再插入 f.js。
 */

/**
 * 上报正文改写（pvuv-rewrite.ts）：本站 origin 由当前访问域名决定，两站正式域名都算本站主机；
 * 令牌路径与语言前缀按本站配置。工具页 #r= 片段与结果页 ?unlock=、&checkout= 属于查询串 / hash，一律丢弃。
 */
export function pvuvRewrite(body: string, config: HostsConfig = templateConfig): string | null {
  return rewritePvuvReport(body, {
    origin: window.location.origin,
    hosts: SITE_IDS.flatMap((id) => config.sites[id].hosts),
    locales: templateConfig.i18n.locales,
    urlFields: PVUV_URL_FIELDS,
    appAreaPrefixes: APP_AREA_PREFIXES,
    onDrop: (kind) => recordPvuvDrop(kind === 'event' ? 'events' : 'fields'),
  })
}

/**
 * 安装传输闸后插入 f.js；已插入时不重复。安装抛错，或装完后 fetch / sendBeacon 不是包装函数时不插入
 * （半装状态下加载 f.js 会失败开放）；下次路由变化时重试。
 */
export function loadPvuvScript(siteId: string, config: HostsConfig = templateConfig): boolean {
  if (document.getElementById(PVUV_SCRIPT_ID)) return false
  installPvuvTransportGuard(PVUV_API_ORIGIN, (body) => pvuvRewrite(body, config))
  if (!pvuvTransportGuardActive()) return false
  const script = document.createElement('script')
  script.id = PVUV_SCRIPT_ID
  script.defer = true
  script.src = `${PVUV_SCRIPT_ORIGIN}/f.js`
  script.setAttribute('data-site', siteId)
  script.setAttribute('data-api', PVUV_API_ORIGIN)
  script.setAttribute('data-exclude', pvuvExcludeAttribute())
  document.head.appendChild(script)
  return true
}
