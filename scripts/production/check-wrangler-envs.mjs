import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AUTH_WORKER_BINDING } from '../deploy/auth-worker-config.mjs'
import { isPlaceholderId } from '../deploy/resources-lib.mjs'
import { isMain } from '../lib/is-main.mjs'

/**
 * add-cloud-production-neon 2.1：web / jobs 的 env.production 与 env.staging（不带预发时为顶层）绑定名集合一致，
 * production 不含任何 staging 资源 ID 或名称，支付显式使用 live，且禁止 AI_FAULT_INJECTION 与 UI_PREVIEW
 * （组件预览页 /dev/ui 只在开发与 staging 开放，模板 add-ui-design-system D6）；
 * web 在开发、staging、production 都声明 RL_SHARE_CARD，且各限流 namespace_id 互不相同（模板 0.4.0）。
 */
const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
/** 各 Cron 档位独有的触发器；档位与 triggers 不一致时 Worker 运行期会拒绝触发。 */
const CRON_PROFILE_TRIGGERS = { reduced: '*/30 * * * *', default: '*/5 * * * *' }
const FORBIDDEN_PRODUCTION_VARS = ['AI_FAULT_INJECTION', 'UI_PREVIEW']
const PRODUCTION_ORIGINS = ['https://ganjiday.com', 'https://arcanumber.com']
/** ratelimits 不从顶层继承：这些绑定在开发、staging 与 production 都必须各自声明（模板 add-og-images 5.2）。 */
const REQUIRED_RATE_LIMITS = { web: ['RL_SHARE_CARD'] }
/**
 * version_metadata 同样不继承：web 的每个环境都要声明 CF_VERSION_METADATA，健康接口才回报 Worker 版本，
 * 发布后核对（scripts/deploy/verify-activation.mjs）才能比对。逐环境核对，不靠 staging 与 production 互比。
 */
const REQUIRED_VERSION_METADATA = { web: 'CF_VERSION_METADATA' }

/** 去掉 JSONC 注释与尾逗号；字符串内的 `//`（如 URL）保持不变 */
export function parseJsonc(text) {
  let out = ''
  let inString = false
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (inString) {
      out += char
      if (char === '\\') {
        out += text[i + 1]
        i += 1
      } else if (char === '"') inString = false
    } else if (char === '"') {
      inString = true
      out += char
    } else if (char === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1
      out += '\n'
    } else if (char === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      // 未闭合的块注释：indexOf 为 -1 会把下标拉回开头死循环，直接报解析错误
      if (end < 0) throw new SyntaxError(`Unterminated /* comment at offset ${i}`)
      i = end + 1
    } else out += char
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
}

/**
 * PLAUSIBLE_SITES 解析：与 packages/config/src/analytics.ts 同一规则（门禁是 .mjs，只能复制一份），
 * 两份实现由 packages/config/src/plausible-sites.cases.json 的同一组用例约束一致。
 */
export function normalizeSiteHost(host) {
  return host
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, '')
    .replace(/\.$/, '')
    .replace(/^www\./, '')
}

export function parsePlausibleSites(raw) {
  const sites = {}
  if (!raw?.trim()) return { sites }
  for (const item of raw.split(',')) {
    const entry = item.trim()
    const at = entry.indexOf('=')
    if (at < 0) return { error: `entry "${entry}" has no "="` }
    const host = normalizeSiteHost(entry.slice(0, at))
    const site = entry.slice(at + 1).trim()
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(host))
      return { error: `entry "${entry}" has an invalid host` }
    if (!/^[^\s=,]+$/.test(site)) return { error: `entry "${entry}" has an invalid site` }
    if (Object.hasOwn(sites, host)) return { error: `host ${host} is mapped twice` }
    sites[host] = site
  }
  return { sites }
}

export function resolvePlausibleSite(sites, fallback, host) {
  const key = normalizeSiteHost(host)
  return sites && Object.hasOwn(sites, key) ? (sites[key] ?? fallback) : fallback
}

/** 一个环境会上报到的全部 site：映射值加上兜底 PLAUSIBLE_DOMAIN；映射无法解析时为空。 */
function plausibleSiteIds(vars = {}) {
  const parsed = parsePlausibleSites(vars.PLAUSIBLE_SITES)
  return new Set(
    [...Object.values(parsed.sites ?? {}), vars.PLAUSIBLE_DOMAIN ?? ''].filter(Boolean),
  )
}

/** pvuv 单站 site id 的格式：与映射值相同（packages/config/src/analytics.ts 的 SITE_PATTERN）。 */
const PVUV_SITE_PATTERN = /^[^\s=,]+$/

/** 一个环境会上报到的全部 pvuv site：映射值加上兜底 PVUV_SITE；映射无法解析时只取兜底。 */
export function pvuvSiteIds(vars = {}) {
  const parsed = parsePlausibleSites(vars.PVUV_SITES)
  return new Set(
    [...Object.values(parsed.sites ?? {}), vars.PVUV_SITE?.trim() ?? ''].filter(Boolean),
  )
}

/**
 * pvuv 配置（add-growth-autoprovision 决策 7）：PVUV_SITES 与 PLAUSIBLE_SITES 同一格式，PVUV_SITE 为单个 site id；
 * staging 与 production 不得共用任何一个 pvuv site id，否则测试流量会计入生产站。
 */
export function checkPvuvVars(app, staging, production = {}) {
  const problems = []
  // staging 为 undefined 表示仓库没有预发：只校验生产自己的映射
  for (const [environment, vars = {}] of [
    ...(staging === undefined ? [] : [['staging', staging]]),
    ['production', production],
  ]) {
    const parsed = parsePlausibleSites(vars.PVUV_SITES)
    if (parsed.error) problems.push(`${app}: env.${environment} PVUV_SITES ${parsed.error}`)
    const site = vars.PVUV_SITE?.trim()
    if (site && !PVUV_SITE_PATTERN.test(site))
      problems.push(`${app}: env.${environment} PVUV_SITE "${site}" is not a valid site id`)
  }
  const productionSites = pvuvSiteIds(production)
  for (const site of staging === undefined ? [] : pvuvSiteIds(staging))
    if (productionSites.has(site))
      problems.push(`${app}: staging and production share pvuv site ${site}`)
  return problems
}

export function bindingNames(env = {}) {
  const names = [
    ...(env.ai ? [`ai:${env.ai.binding}`] : []),
    ...(env.r2_buckets ?? []).map((item) => `r2:${item.binding}`),
    ...(env.kv_namespaces ?? []).map((item) => `kv:${item.binding}`),
    ...(env.hyperdrive ?? []).map((item) => `hyperdrive:${item.binding}`),
    ...(env.workflows ?? []).map((item) => `workflow:${item.binding}`),
    ...(env.queues?.producers ?? []).map((item) => `queue-producer:${item.binding}`),
    ...(env.queues?.consumers ?? []).map((_item, index) => `queue-consumer:${index}`),
    ...(env.ratelimits ?? []).map((item) => `ratelimit:${item.name}`),
    ...(env.services ?? []).map((item) => `service:${item.binding}`),
  ]
  return names.sort()
}

/** 收集 env 中所有字符串值，用于查找 staging 资源泄漏 */
function strings(value, out = []) {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const item of value) strings(item, out)
  else if (value && typeof value === 'object')
    for (const item of Object.values(value)) strings(item, out)
  return out
}

export function checkEnvs(app, config) {
  const problems = []
  const staging = config.env?.staging
  const production = config.env?.production
  if (!production) return [`${app}: env.production is required`]
  // 绑定不从顶层继承：有预发时与 staging 比对；不带预发的项目与顶层（本地开发）比对（drop-derived-staging D4）。
  const against = staging ? '' : ' (compared with top-level; this project has no staging)'
  const a = bindingNames(staging ?? config)
  // 登录 Worker 只在线上有、顶层不声明（checkAuthWorker 单独核对），与顶层比对时不算多出来的
  const b = bindingNames(production).filter(
    (item) => staging || item !== `service:${AUTH_WORKER_BINDING}`,
  )
  for (const name of a.filter((item) => !b.includes(item)))
    problems.push(`${app}: production is missing binding ${name}${against}`)
  for (const name of b.filter((item) => !a.includes(item)))
    problems.push(`${app}: production has extra binding ${name}${against}`)
  // 生产自身的规则始终执行；两环境对比只在仓库带预发时执行（drop-derived-staging D4）
  problems.push(...checkProduction(app, production))
  if (staging) problems.push(...checkStagingIsolation(app, staging, production))
  problems.push(
    ...checkPvuvVars(app, staging ? (staging.vars ?? {}) : undefined, production.vars ?? {}),
  )
  for (const key of FORBIDDEN_PRODUCTION_VARS)
    if (production.vars && key in production.vars)
      problems.push(`${app}: production must not set ${key}`)
  // 限流命名空间按账号计数：任意两个环境共用 namespace_id 会让计数串到一起。
  const environments = [
    ['top-level', config],
    ...(staging ? [['staging', staging]] : []),
    ['production', production],
  ]
  const namespaces = new Map()
  for (const [environment, env] of environments) {
    const versionBinding = REQUIRED_VERSION_METADATA[app]
    if (versionBinding && env.version_metadata?.binding !== versionBinding)
      problems.push(
        `${app}: ${environment} must declare "version_metadata": { "binding": "${versionBinding}" }`,
      )
    const names = new Set((env.ratelimits ?? []).map((item) => item.name))
    for (const name of REQUIRED_RATE_LIMITS[app] ?? [])
      if (!names.has(name)) problems.push(`${app}: ${environment} is missing ratelimit ${name}`)
    for (const item of env.ratelimits ?? []) {
      const owner = namespaces.get(item.namespace_id)
      if (owner)
        problems.push(
          `${app}: ratelimit namespace_id ${item.namespace_id} is shared by ${owner} and ${environment} ${item.name}`,
        )
      else namespaces.set(item.namespace_id, `${environment} ${item.name}`)
    }
  }
  // 成本基线（docs/runbooks/production-neon.md §4）：五分钟心跳会让 Neon 常驻，恢复默认档须显式声明。
  if (app === 'jobs') {
    const profile = production.vars?.CRON_PROFILE
    const crons = production.triggers?.crons ?? []
    if (!Object.hasOwn(CRON_PROFILE_TRIGGERS, profile))
      problems.push('jobs: production CRON_PROFILE must be declared as reduced or default')
    else if (
      Object.entries(CRON_PROFILE_TRIGGERS).some(
        ([name, trigger]) => crons.includes(trigger) !== (name === profile),
      )
    )
      problems.push(`jobs: production crons do not match CRON_PROFILE=${profile}`)
  }
  return problems
}

/**
 * 本项目生产的固定资源与域名（项目改动）：绑定集合相同并不能发现模板资源名，生产必须使用本项目已预配的资源。
 * 与模板的 checkEnvs 分开，模板用例的通用夹具（acme）不受这些项目常量影响；命令入口两者都跑。
 */
export function checkProjectProduction(app, config) {
  const problems = []
  const production = config.env?.production
  if (!production) return problems
  if (production.vars?.PAYMENT_MODE !== 'live')
    problems.push(`${app}: production PAYMENT_MODE must be live`)

  if (production.name !== `xuanxue-${app}-production`)
    problems.push(`${app}: unexpected production Worker name`)
  if (production.workers_dev !== false || production.preview_urls !== false)
    problems.push(`${app}: production workers.dev and preview URLs must be disabled`)
  const bucketNames = {
    FILES: 'xuanxue-files-production',
    // 近几版构建文件，满期自动清理：绝不能指向用户文件的桶
    RELEASE_ASSETS: 'xuanxue-release-assets-production',
  }
  for (const bucket of production.r2_buckets ?? [])
    if (bucket.bucket_name !== bucketNames[bucket.binding])
      problems.push(`${app}: unexpected production R2 bucket ${bucket.bucket_name}`)
  const queueNames = {
    EMAIL_QUEUE: 'xuanxue-email-production',
    EVENTS_QUEUE: 'xuanxue-events-production',
    // 模板 0.2.0：events 死信队列（producer EVENTS_DLQ + 死信消费者）
    EVENTS_DLQ: 'xuanxue-events-dlq-production',
  }
  for (const producer of production.queues?.producers ?? [])
    if (producer.queue !== queueNames[producer.binding])
      problems.push(`${app}: unexpected production queue for ${producer.binding}`)
  for (const consumer of production.queues?.consumers ?? [])
    if (!Object.values(queueNames).includes(consumer.queue))
      problems.push(`${app}: unexpected production consumer queue ${consumer.queue}`)
  const stagingRatelimits = new Set(
    (config.env?.staging?.ratelimits ?? []).map((item) => item.namespace_id),
  )
  for (const limit of production.ratelimits ?? [])
    if (stagingRatelimits.has(limit.namespace_id))
      problems.push(`${app}: production reuses staging ratelimit namespace ${limit.name}`)

  if (app === 'web') {
    if (production.vars?.APP_URL !== PRODUCTION_ORIGINS[1])
      problems.push('web: production APP_URL must be the western origin')
    if (production.vars?.R2_FILES_BUCKET !== 'xuanxue-files-production')
      problems.push('web: production R2_FILES_BUCKET must match the FILES bucket')
    const expectedDomains = PRODUCTION_ORIGINS.map((origin) => new URL(origin).hostname)
    const routes = production.routes ?? []
    if (
      routes.length !== expectedDomains.length ||
      expectedDomains.some(
        (domain) =>
          !routes.some((route) => route.pattern === domain && route.custom_domain === true),
      )
    )
      problems.push('web: production routes must bind both production custom domains')
  }
  return problems
}

/** 生产自身：不得指向预发或 workers.dev，分析站点映射必须能解析（有无预发都执行） */
function checkProduction(app, production) {
  const problems = []
  for (const value of strings(production))
    if (/-staging$|workers\.dev/.test(value))
      problems.push(`${app}: production references staging value ${value}`)
  const parsed = parsePlausibleSites(production.vars?.PLAUSIBLE_SITES)
  if (parsed.error) problems.push(`${app}: env.production PLAUSIBLE_SITES ${parsed.error}`)
  return problems
}

/** 预发与生产不得共用资源与站点（只在仓库带预发时适用） */
function checkStagingIsolation(app, staging, production) {
  const problems = []
  // 生成器占位 ID 不是真实资源，按共享判定排除（add-deploy-autoprovision 1.2，design 决策 3）。
  const stagingIds = new Set(
    strings(staging).filter((value) => /^[a-f0-9]{32}$/.test(value) && !isPlaceholderId(value)),
  )
  // 账号 ID 在两个环境中合法相同（R2 / Gateway 账号）
  for (const value of strings(staging.vars ?? {})) stagingIds.delete(value)
  for (const value of strings(production))
    if (stagingIds.has(value))
      problems.push(`${app}: production reuses staging resource id ${value}`)
  // 站点串扰：staging 不得复用生产域名或分析 site，否则 sitemap / canonical / 埋点都会串站。
  if (staging.vars?.APP_URL && staging.vars.APP_URL === production.vars?.APP_URL)
    problems.push(`${app}: staging and production share APP_URL ${staging.vars.APP_URL}`)
  if (
    staging.vars?.PLAUSIBLE_DOMAIN &&
    staging.vars.PLAUSIBLE_DOMAIN === production.vars?.PLAUSIBLE_DOMAIN
  )
    problems.push(
      `${app}: staging and production share PLAUSIBLE_DOMAIN ${staging.vars.PLAUSIBLE_DOMAIN}`,
    )
  // 多站映射同样不得把 staging 的任何访问域名指向生产 site（含生产兜底），反之亦然。
  const parsed = parsePlausibleSites(staging.vars?.PLAUSIBLE_SITES)
  if (parsed.error) problems.push(`${app}: env.staging PLAUSIBLE_SITES ${parsed.error}`)
  const productionSites = plausibleSiteIds(production.vars)
  for (const site of plausibleSiteIds(staging.vars)) {
    // 两边兜底相同已在上面报告，这里只报涉及映射的共用。
    const bothFallback =
      site === staging.vars?.PLAUSIBLE_DOMAIN && site === production.vars?.PLAUSIBLE_DOMAIN
    if (productionSites.has(site) && !bothFallback)
      problems.push(`${app}: staging and production share Plausible site ${site}`)
  }
  return problems
}

/** 同一环境的 web 与 jobs 必须上报到同一站点，否则服务端事件会串到别的 site。 */
export function checkSiteVars(web, jobs) {
  const problems = []
  const environments = ['staging', 'production'].filter(
    (environment) => web.env?.[environment] || jobs.env?.[environment],
  )
  for (const environment of environments)
    for (const key of ['APP_URL', 'PLAUSIBLE_DOMAIN', 'PLAUSIBLE_HOST', 'PLAUSIBLE_SITES']) {
      const a = web.env?.[environment]?.vars?.[key]
      const b = jobs.env?.[environment]?.vars?.[key]
      if ((a ?? '') !== (b ?? ''))
        problems.push(`${environment}: web and jobs disagree on ${key} (${a ?? ''} / ${b ?? ''})`)
    }
  return problems
}

/** web 调用分享卡渲染 Worker 的服务绑定名（openspec web-worker-slim 决策 2，项目改动） */
export const SHARE_RENDERER_BINDING = 'SHARE_RENDERER'
const SHARE_RENDERER_ENVIRONMENTS = ['staging', 'production']

/**
 * 分享卡渲染 Worker（项目改动）：服务绑定不从顶层继承，web 的顶层（本地开发）、staging、production 都要声明
 * SHARE_RENDERER，且指向同一环境的渲染 Worker 名；渲染 Worker 各环境都不开 workers.dev、预览地址，不绑路由，
 * 公网无法直接访问。web 没有声明该绑定且没有渲染 Worker 时（模板或回滚前的旧版本）不检查。
 */
export function checkShareRenderer(web, renderer) {
  const problems = []
  const declares = (section) =>
    (section?.services ?? []).some((item) => item.binding === SHARE_RENDERER_BINDING)
  const anyBinding = [web, ...SHARE_RENDERER_ENVIRONMENTS.map((name) => web?.env?.[name])].some(
    declares,
  )
  if (!renderer) {
    if (anyBinding)
      problems.push(
        `web: declares ${SHARE_RENDERER_BINDING} but apps/share-renderer/wrangler.jsonc is missing`,
      )
    return problems
  }
  const environments = [
    ['top-level', web, renderer],
    ...SHARE_RENDERER_ENVIRONMENTS.filter((name) => web?.env?.[name] || renderer.env?.[name]).map(
      (name) => [`env.${name}`, web?.env?.[name], renderer.env?.[name]],
    ),
  ]
  for (const [where, webSection, rendererSection] of environments) {
    if (!rendererSection) {
      problems.push(`share-renderer: ${where} is missing`)
      continue
    }
    if (!rendererSection.name)
      problems.push(`share-renderer: ${where} must declare its Worker name`)
    if (rendererSection.workers_dev !== false || rendererSection.preview_urls !== false)
      problems.push(`share-renderer: ${where} must disable workers.dev and preview URLs`)
    if (rendererSection.routes?.length || rendererSection.route)
      problems.push(`share-renderer: ${where} must not bind routes`)
    const binding = (webSection?.services ?? []).find(
      (item) => item.binding === SHARE_RENDERER_BINDING,
    )
    if (!binding)
      problems.push(`web: ${where} is missing service binding ${SHARE_RENDERER_BINDING}`)
    else if (rendererSection.name && binding.service !== rendererSection.name)
      problems.push(
        `web: ${where} ${SHARE_RENDERER_BINDING} must point to ${rendererSection.name} (now ${binding.service})`,
      )
  }
  const production = renderer.env?.production
  if (production && production.name !== 'xuanxue-share-renderer-production')
    problems.push('share-renderer: unexpected production Worker name')
  return problems
}

/**
 * 登录 Worker（项目改动，openspec move-sign-in-near-database）：staging 与 production 都要绑定，且指向同环境的 Worker；
 * 本地没有它，顶层不声明。AUTH_WORKER 变量会让 Worker 接受内部转发的请求头与访客 IP，公开的 web 任何环境都不许设置。
 */
export function checkAuthWorker(web) {
  const problems = []
  const bound = (section) =>
    (section?.services ?? []).find((item) => item.binding === AUTH_WORKER_BINDING)
  if (bound(web))
    problems.push(
      `web: top-level must not bind ${AUTH_WORKER_BINDING} (local dev has no such Worker)`,
    )
  for (const name of ['staging', 'production']) {
    const section = web.env?.[name]
    if (!section) continue
    const expected = `xuanxue-web-auth-${name}`
    if (bound(section)?.service !== expected)
      problems.push(`web: env.${name} ${AUTH_WORKER_BINDING} must point to ${expected}`)
  }
  for (const [where, section] of [['top-level', web], ...Object.entries(web.env ?? {})])
    if (section?.vars && 'AUTH_WORKER' in section.vars)
      problems.push(`web: ${where} must not set AUTH_WORKER (forged client IPs would be trusted)`)
  return problems
}

/**
 * 发版文件桶（项目改动）会按期清空，还能经公开地址读取：web 与 jobs 的任何其他绑定都不能指向它。
 * 各环境的桶名放在一起比，预发的文件绑定误填成生产的发版文件桶也会报出。
 */
export function checkReleaseAssetsBucket(web, jobs) {
  const bindings = Object.entries({ web, jobs }).flatMap(([app, config]) =>
    [
      ['top-level', config],
      ...Object.entries(config.env ?? {}).map(([k, v]) => [`env.${k}`, v]),
    ].flatMap(([where, section]) =>
      (section.r2_buckets ?? []).map((item) => ({ app, where, ...item })),
    ),
  )
  const isRelease = (item) => item.binding === 'RELEASE_ASSETS'
  const release = new Set(bindings.filter(isRelease).map((item) => item.bucket_name))
  return bindings
    .filter((item) => !isRelease(item) && release.has(item.bucket_name))
    .map(
      ({ app, where, binding, bucket_name }) =>
        `${app}: ${where} ${binding} must not use the release assets bucket ${bucket_name} (its files expire)`,
    )
}

/** 读取 `root` 下 web 与 jobs 的配置并核对；读不出或不是合法 JSONC 时直接报错，不把它当成「没有问题」。 */
export function wranglerEnvProblems(root = repoRoot) {
  const configs = {}
  const problems = []
  for (const app of ['web', 'jobs']) {
    try {
      configs[app] = parseJsonc(readFileSync(resolve(root, `apps/${app}/wrangler.jsonc`), 'utf8'))
    } catch (error) {
      problems.push(`${app}: apps/${app}/wrangler.jsonc cannot be parsed (${error.message})`)
    }
  }
  // 分享卡渲染 Worker 是项目自有应用；没有它时 checkShareRenderer 只查 web 有没有残留绑定
  const rendererFile = resolve(root, 'apps/share-renderer/wrangler.jsonc')
  if (existsSync(rendererFile))
    try {
      configs.renderer = parseJsonc(readFileSync(rendererFile, 'utf8'))
    } catch (error) {
      problems.push(
        `share-renderer: apps/share-renderer/wrangler.jsonc cannot be parsed (${error.message})`,
      )
    }
  if (problems.length) return problems
  return [
    ...['web', 'jobs'].flatMap((app) => checkEnvs(app, configs[app])),
    ...['web', 'jobs'].flatMap((app) => checkProjectProduction(app, configs[app])),
    ...checkSiteVars(configs.web, configs.jobs),
    ...checkShareRenderer(configs.web, configs.renderer),
    ...checkAuthWorker(configs.web),
    ...checkReleaseAssetsBucket(configs.web, configs.jobs),
  ]
}

if (isMain(import.meta.url)) {
  const problems = wranglerEnvProblems()
  for (const line of problems) console.error(line)
  process.exitCode = problems.length ? 1 : 0
}
