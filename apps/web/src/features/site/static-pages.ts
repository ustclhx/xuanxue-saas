import { templateConfig } from '../../server/template-config.ts'
import {
  hasTojeongShareQuery,
  TOJEONG_PATH,
  TOJEONG_QUERY_ROBOTS,
} from '../east-content/tojeong/paths.ts'
import { prefixLocale } from '../i18n/url-prefix.ts'
import { isPrerenderedPath } from '../marketing/prerender.ts'
import { isMoonQueryRequest } from '../west-content/moon/paths.ts'
import { EAST_ENGLISH_PATH, EAST_ENGLISH_URL, resolveSite, siteOfLocale } from './site.ts'

/**
 * 内部路径，对外一律 404：
 * - `/_site`：只给构建期预渲染请求使用的页面路由；
 * - `/_data`：服务端按需读取的内部静态资源（内容正文，web-worker-slim 决策 1），只经 ASSETS 绑定读取。
 * 按解码后的路径判断，`/%5fsite/…` 与 `/_site/…` 一致；解码失败的地址按非法路径处理（视为内部路径，返回 404 而不是 500）。
 * 项目闸门（server/project-gate.ts）据此不按原地址读静态资源，Worker 入口（server.ts）据此拦下；其他源码不自己写正则。
 */
export function isInternalSitePath(pathname: string): boolean {
  let path: string
  try {
    path = decodeURI(pathname)
  } catch {
    return true
  }
  return /^\/_(?:site|data)(?:\/|$)/.test(path)
}

/** 内部数据路径 `/_data`（isInternalSitePath 的一部分）：没有对应的页面路由，交给应用渲染本站风格的 404 */
export function isInternalDataPath(pathname: string): boolean {
  let path: string
  try {
    path = decodeURI(pathname)
  } catch {
    return false
  }
  return /^\/_data(?:\/|$)/.test(path)
}

/** 构建期用仅存在于本地 preview 的随机令牌授权内部入口，并按语言还原真实站点 Host。 */
export function prerenderRequest(request: Request, token?: string): Request | null {
  if (!token || request.headers.get('x-site-prerender') !== token) return null
  const url = new URL(request.url)
  const path = url.pathname.replace(/\/+$/, '') || '/'
  // 东方站英文页面（入口页 / 落地页与 5b 根路径英文页面）的预渲染文件在 `/en/…` 命名空间：
  // en 的归属站点是西方站，但这些页面属于东方站（D5、features/east-en/paths.ts）
  const eastEnglish = path === EAST_ENGLISH_PATH || path.startsWith(`${EAST_ENGLISH_PATH}/`)
  const site = eastEnglish
    ? 'east'
    : (siteOfLocale(
        prefixLocale(path, templateConfig.i18n.locales) ?? templateConfig.i18n.defaultLocale,
        templateConfig,
      ) ?? 'west')
  url.host = templateConfig.sites[site].hosts[0] ?? url.host
  // 东方站英文页面的对外地址没有 `/en` 前缀（使用者 2026-11-20）：以东方站根路径地址渲染、输出到 `en/…`，
  // 不请求 `/en/…`（运行时 `/en` 301 到 `/`，其他 `/en/*` 404）
  if (eastEnglish) url.pathname = path.slice(EAST_ENGLISH_PATH.length) || EAST_ENGLISH_URL
  return new Request(url, request)
}

/**
 * /favicon.ico 按 Host 直接返回本站图标（200），不再重定向：发布门禁 check-site-isolation 要求 200，
 * 部分爬虫也不跟随图标重定向。本地开发没有 ASSETS 时由 routes/favicon[.]ico.ts 重定向兜底。
 */
export async function siteFaviconResponse(
  request: Request,
  fetchAsset: (request: Request) => Promise<Response>,
): Promise<Response | null> {
  const url = new URL(request.url)
  if (url.pathname !== '/favicon.ico' || !['GET', 'HEAD'].includes(request.method)) return null
  const site = resolveSite(url.host, templateConfig)
  const response = await fetchAsset(
    new Request(new URL(`/images/favicon-${site.id}.ico`, url), request),
  )
  if (!response.ok) return null
  const result = new Response(response.body, response)
  result.headers.set('cache-control', 'public, max-age=86400')
  return result
}

function isTojeongPath(path: string): boolean {
  try {
    return decodeURI(path) === `/ko${TOJEONG_PATH}`
  } catch {
    return false
  }
}

/** 只读取已知站点的公开 HTML；预览 Host 走 SSR，保留西方品牌与 noindex。 */
export async function staticPageResponse(
  request: Request,
  fetchAsset: (request: Request) => Promise<Response>,
): Promise<Response | null> {
  const url = new URL(request.url)
  const site = resolveSite(url.host, templateConfig)
  if (
    !site.known ||
    !templateConfig.marketing.enabled ||
    !['GET', 'HEAD'].includes(request.method) ||
    !isPrerenderedPath(url.pathname, templateConfig.i18n.locales) ||
    // 月相月份页带 `?year=`：走 SSR 渲染所请求的年份并输出 noindex（content-growth-v2-tools 第 19 组）
    isMoonQueryRequest(url.pathname, url.searchParams)
  )
    return null
  const path = url.pathname.replace(/\/+$/, '') || '/'
  // 东方站 `/` 是英文首页：读取预渲染的 en.html（site.ts EAST_ENGLISH_URL）；东方站其他无前缀地址
  // 能走到这里的只有已放行的根路径英文页面（站点守卫），文件在 `en/…`（features/east-en/paths.ts）
  const eastEnglish =
    site.id === 'east' && prefixLocale(path, templateConfig.i18n.locales) === undefined
  url.pathname =
    path === '/'
      ? site.id === 'east'
        ? `${EAST_ENGLISH_PATH}.html`
        : '/index.html'
      : eastEnglish
        ? `${EAST_ENGLISH_PATH}${path}.html`
        : `${path}.html`
  url.search = ''
  const response = await fetchAsset(new Request(url, request))
  if (!response.ok) return null
  const search = new URL(request.url).searchParams
  // 토정비결分享参数（`?gwae=`、`?year=`）读到的是同一份预渲染 HTML，canonical 已指向工具页；
  // 用响应头补上 noindex, follow（content-growth-v2-tools 决策 8「索引」）
  const robots = search.has('r')
    ? 'noindex, nofollow'
    : isTojeongPath(path) && hasTojeongShareQuery(search)
      ? TOJEONG_QUERY_ROBOTS
      : null
  if (!robots) return response
  const result = new Response(response.body, response)
  result.headers.set('x-robots-tag', robots)
  return result
}
