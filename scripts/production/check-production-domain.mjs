import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain } from '../lib/is-main.mjs'
import { parseJsonc } from './check-wrangler-envs.mjs'

/**
 * 生产发布前核对生产域名：新项目由生成器把 web 生产自定义域名与发布流水线的 PRODUCTION_URL 设成占位值
 * （configure-production-domain.invalid / configure-production-url.invalid），忘了改时首发会在挂自定义域名这一步失败，
 * 而此时数据库迁移已经跑完。生产发布流水线第一步运行本检查，不合格就在迁移前失败。
 * 模板仓库的 pnpm check 不跑它：生成项目的生产段要保留占位，等上线前由项目自己填写。
 *
 * 规则：生产 APP_URL 与 PRODUCTION_URL 都必须逐字写成 https://<小写主机名>（不带末尾斜杠、端口、路径、问号、井号、
 * 末尾点），两者相同，这个主机就是主域。发布前校验、部署后的健康检查（拼 /api/health）和站点隔离检查用的是同一个写法，
 * 写法不同会在部署后才失败。routes 里必须有主域且 custom_domain: true；另外只允许主域对应的裸域或 www 别名
 * （常见的 www 跳转），其他域名和占位值一律拒绝；routes 的域名同样写成小写、不带末尾点。
 *
 * 项目扩展（xuanxue 东西两站共用一个 Worker）：环境变量 PRODUCTION_SITE_URLS 列出全部站点根地址（空格分隔），
 * 每个都按 APP_URL 同样的写法逐字校验，主域必须在其中；每个站点在 routes 里都要有自己的 custom_domain: true，
 * routes 只允许这些站点及其裸域或 www 别名。不设时与模板一样只认单一主域。
 */
const PLACEHOLDER = /(^|\.)(invalid|example|test|localhost)$/
const WRANGLER = 'apps/web/wrangler.jsonc'
const WORKFLOW = '.github/workflows/deploy-production.yml'

export function normalizeHost(host) {
  return String(host ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.+$/, '')
}

/** 必须逐字是 https://<小写主机名>；不合格返回 { error }（含应写成的样子） */
export function siteRoot(value) {
  const raw = String(value ?? '')
  let url
  try {
    url = new URL(raw)
  } catch {
    return { error: '不是有效地址，写成 https://<生产主域>' }
  }
  const host = normalizeHost(url.hostname)
  const expected = host ? `https://${host}` : 'https://<生产主域>'
  if (url.protocol !== 'https:' || url.username || url.password || url.port || raw !== expected)
    return {
      error: `要逐字写成 ${expected}（https、小写主机名，不带末尾斜杠、端口、路径、问号、井号或末尾点），现在是 ${raw}`,
    }
  if (PLACEHOLDER.test(host)) return { error: `主机 ${host} 是占位值，改成 https://<生产主域>` }
  return { host }
}

const aliasOf = (host) => (host.startsWith('www.') ? host.slice(4) : `www.${host}`)

/** @returns {string[]} 问题列表，空表示通过 */
export function checkProductionDomain({ wrangler, productionUrl, siteUrls = [] }) {
  const problems = []
  const production = wrangler?.env?.production ?? {}
  const app = siteRoot(production.vars?.APP_URL)
  if (app.error) problems.push(`${WRANGLER} 生产段 vars.APP_URL：${app.error}`)
  const live = siteRoot(productionUrl)
  if (live.error) problems.push(`${WORKFLOW} 的 PRODUCTION_URL：${live.error}`)
  const primary = app.host
  if (primary && live.host && live.host !== primary)
    problems.push(
      `${WORKFLOW} 的 PRODUCTION_URL 主机 ${live.host} 与 ${WRANGLER} 生产 APP_URL 的主机 ${primary} 不一致；两处都改成同一个生产主域`,
    )
  // 多站：每个站点根地址同样逐字校验；主域必须是其中之一
  const sites = []
  for (const url of siteUrls) {
    const site = siteRoot(url)
    if (site.error) problems.push(`${WORKFLOW} 的 PRODUCTION_SITE_URLS：${site.error}`)
    else sites.push(site.host)
  }
  if (primary && sites.length && !sites.includes(primary))
    problems.push(
      `${WORKFLOW} 的 PRODUCTION_SITE_URLS 不含生产主域 ${primary}；列出全部站点，主域也要在内`,
    )
  const allowed = new Set([primary, ...sites].filter(Boolean).flatMap((h) => [h, aliasOf(h)]))
  const routes = (production.routes ?? []).map((route) => ({
    raw: String(route?.pattern ?? ''),
    host: normalizeHost(route?.pattern),
    custom: route?.custom_domain === true,
  }))
  if (routes.length === 0)
    problems.push(
      `${WRANGLER} 生产段没有 routes：加上 { "pattern": "<生产主域>", "custom_domain": true }`,
    )
  for (const route of routes) {
    if (route.raw !== route.host)
      problems.push(
        `${WRANGLER} 生产段 routes 里的 ${route.raw} 要写成 ${route.host}（小写、不带末尾点）`,
      )
    if (PLACEHOLDER.test(route.host))
      problems.push(`${WRANGLER} 生产段 routes 里的 ${route.host} 是占位值，改成生产主域`)
    else if (primary && !allowed.has(route.host))
      problems.push(
        sites.length
          ? `${WRANGLER} 生产段 routes 里的 ${route.host} 不是 PRODUCTION_SITE_URLS 列出的站点，也不是它们的裸域或 www 别名`
          : `${WRANGLER} 生产段 routes 里的 ${route.host} 既不是生产主域 ${primary}，也不是它的裸域或 www 别名`,
      )
  }
  if (primary && !PLACEHOLDER.test(primary) && routes.length) {
    for (const host of [...new Set([primary, ...sites])]) {
      const main = routes.find((route) => route.host === host)
      const label = host === primary ? `生产主域 ${host}（与 APP_URL 一致）` : `站点 ${host}`
      if (!main) problems.push(`${WRANGLER} 生产段 routes 缺少${label}`)
      else if (!main.custom)
        problems.push(`${WRANGLER} 生产段 routes 里的 ${host} 要设 "custom_domain": true`)
    }
  }
  return problems
}

if (isMain(import.meta.url)) {
  const rootIndex = process.argv.indexOf('--root')
  const root = rootIndex > 0 ? (process.argv[rootIndex + 1] ?? '.') : '.'
  const wrangler = parseJsonc(readFileSync(join(root, WRANGLER), 'utf8'))
  const siteUrls = (process.env.PRODUCTION_SITE_URLS ?? '').split(/\s+/).filter(Boolean)
  const problems = checkProductionDomain({
    wrangler,
    productionUrl: process.env.PRODUCTION_URL,
    siteUrls,
  })
  for (const problem of problems) console.error(problem)
  if (problems.length) {
    console.error(
      '生产域名未配置好，已在迁移和部署之前停止：本次发布没有改动数据库和线上版本，改好后重新发布即可。',
    )
    process.exit(1)
  }
  const hosts = siteUrls.length
    ? siteUrls.map((url) => siteRoot(url).host)
    : [siteRoot(process.env.PRODUCTION_URL).host]
  console.log(`生产域名检查通过：${hosts.join('、')}`)
}
