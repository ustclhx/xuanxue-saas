// Worker 入口（wrangler.jsonc 的 main）。
// 每个请求先经项目闸门（server/project-gate.ts，项目自有），再查预渲染静态资源，命中直接返回；
// 其余请求在交给 TanStack Start 处理之前校验环境变量与核心绑定，缺失或非法时返回 500。
// 启用插件声明的绑定按插件单独校验，缺失只让该插件入口返回 503（env.ts）。
// 本项目的项目闸门按 Host 识别东方站 / 西方站：地址规范化与语言前缀跳转、按 Host 读取本站预渲染页与站点图标；
// 动态请求仍经 gateSiteRequest：不属于本站的语言改写到本站风格的 404（features/site/gate.ts）。
// IndexNow 密钥文件（features/seo/indexnow-key.ts）在公开 API 闸之后、Start 之前返回。
// /admin/** 的请求先经角色守卫，非 admin 与不存在的页面得到相同的 404（features/admin/gate.ts）。
// 之后由 Paraglide 按 URL 前缀 / Cookie 确定本次请求的语言（features/i18n/routing.ts）。
// 账户站点同样只取自 Host（accountSiteOf），传给认证实例与空间解析，客户端无法指定（openspec split-site-accounts 决策 1）。
// 每个请求先建立日志上下文（新生成的 UUIDv7 请求 ID，附 Cloudflare 的 cf-ray 便于对照平台日志），
// 结束时输出一行 `http.request`（@xuanxue/shared/log）。
// 登录、注册与其他扣防刷额度的认证接口经服务绑定 AUTH_NEAR_DB 转给部署在数据库旁边的登录 Worker：同一份代码，由变量 AUTH_WORKER 区分
// （server/cloudflare/auth-worker.ts）；没有绑定时在当前 Worker 里执行。
// 启用插件（plugins.worker.gen.ts）的 fetch 前置处理在网关与 Start 之前依次调用，返回 Response 即结束；
// 插件入口的具名导出（Durable Object 类等）由本入口原样导出，wrangler 绑定按类名引用。

import { createStartHandler } from '@tanstack/react-start/server'
import { type AuthEmail, parseAuthEnv, type SendAuthEmail } from '@xuanxue/auth'
import { loadEnv, plausibleSite, pvuvSite, type SiteId, siteBrandName } from '@xuanxue/config'
import type { Database } from '@xuanxue/db'
import {
  createCacheFailureMonitor,
  type KeyValueStore,
  monitorKeyValueStore,
  type RequestMetadata,
} from '@xuanxue/platform'
import {
  createCloudflareBackgroundTasks,
  createCloudflareDatabase,
  createCloudflareKv,
  createCloudflareQueue,
  createCloudflareRateLimiter,
  createCloudflareRequestMetadata,
} from '@xuanxue/platform/cloudflare'
import { AppError, toErrorResponse } from '@xuanxue/shared'
import { log, withLogContext } from '@xuanxue/shared/log'
import { reportedPath } from '@xuanxue/shared/route-path'
import { createShareCardInvalidator, getFileDownload } from '@xuanxue/storage'
import { createCloudflareStorage } from '@xuanxue/storage/cloudflare'
import { APIError } from 'better-auth/api'
import { gateAdminRequest } from './features/admin/gate.ts'
import { handleAuthRequest } from './features/admin/impersonation-http.ts'
import { referrerPolicy } from './features/analytics/referrer-policy.ts'
import { createSignUpRecorder } from './features/analytics/server.ts'
import {
  gatePublicApiRequest,
  isPublicApiPath,
  normalizePublicApiNotFound,
} from './features/api-keys/gate.ts'
import { createBillingDeletionSteps } from './features/billing/deletion.server.ts'
import { type DailyCacheStore, dailyPageCache } from './features/daily/page-cache.ts'
import { assertSignupAdmission } from './features/growth/service.ts'
import { gateLocaleRequest } from './features/i18n/gate.ts'
import { localizeRequest } from './features/i18n/request.server.ts'
import {
  cacheAlertSender,
  type OperationsQueueMessage,
} from './features/notifications/operations.ts'
import { createPluginAiWorkflow, runPluginFetch } from './features/plugins/extensions.ts'
import { workspaceContentDeletionStep } from './features/readings/deletion.server.ts'
import { unlockSignupEntry } from './features/readings/unlock-entry.server.ts'
import { indexNowKeyFile } from './features/seo/indexnow-key.ts'
import { responseRobotsTag } from './features/seo/robots-header.ts'
import { gateSiteRequest } from './features/site/gate.ts'
import { accountSiteOf, siteHosts, siteOrigin } from './features/site/site.ts'
import {
  isInternalDataPath,
  isInternalSitePath,
  prerenderRequest,
} from './features/site/static-pages.ts'
import workerPlugins from './plugins.worker.gen.ts'
import { withSecurityNonce } from './security-context.server.ts'
import { withSecurityHeaders, withStaticSecurityHeaders } from './security-headers.ts'
import { type AfterResponse, createAfterResponse } from './server/after-response.ts'
import { createWebAuth } from './server/auth.ts'
import { createQueueAuthEmailSender, userLocaleByEmail } from './server/auth-email.ts'
import { responseBeforeRuntime, staticDirectoryResponse } from './server/cloudflare/assets.ts'
import {
  authWorkerBinding,
  forwardToAuthWorker,
  isAuthWorker,
  openForwardedRequest,
  runsNearDatabase,
} from './server/cloudflare/auth-worker.ts'
import {
  checkEnv,
  pluginBindingStatus,
  shareRendererBinding,
  webEnvSchema,
} from './server/cloudflare/env.ts'
import { captureServerError, instrumentWeb, sentryEnabled } from './server/cloudflare/sentry.ts'
import { bindContentAssets } from './server/content-assets.ts'
import { authErrorUrl } from './server/login-redirect.server.ts'
import { renderPage } from './server/render.ts'
import { withRequestedPath } from './server/request-path.server.ts'
import { getWebRuntime, type WebRuntime, withWebRuntime } from './server/runtime.ts'
import { SENTRY_TEST_PATH, sentryTest } from './server/sentry-test.ts'
import { guardServerFnPath } from './server/server-fn-guard.ts'
import { templateConfig } from './server/template-config.ts'

export * from './plugins.worker.gen.ts'

const startHandler = guardServerFnPath(
  createStartHandler((context) => renderPage(context, captureServerError)),
)

const worker = instrumentWeb({
  fetch(incoming, env, ctx) {
    const buildRequest = prerenderRequest(incoming, env.SITE_PRERENDER_TOKEN)
    const { pathname } = new URL(incoming.url)
    const internal = !buildRequest && isInternalSitePath(pathname)
    // 内部 `/_site` 页面路由对外 404；内部数据 `/_data` 只对要 HTML 的 GET/HEAD 渲染本站风格的 404，
    // 其余（不接受 HTML 的 Accept、其他方法）直接纯文本 404，不让框架给 406/405（审查 #460 第 2 轮）
    if (internal && !(isInternalDataPath(pathname) && wantsHtmlPage(incoming)))
      return Promise.resolve(
        new Response('Not Found', { status: 404, headers: { 'cache-control': 'no-store' } }),
      )
    // 框架按大小写区分 Accept 的媒体类型，`TEXT/HTML` 之类会得 406；要渲染 404 页面的内部请求统一成
    // text/html（审查 #460 第 3 轮）。正常页面的请求头不动
    const request = buildRequest ?? (internal ? withHtmlAccept(incoming) : incoming)
    const invalid = checkEnv(env)
    if (invalid) return Promise.resolve(invalid)
    if (new URL(request.url).pathname === SENTRY_TEST_PATH)
      return sentryTest(request, getWebRuntime())
    // pvuv 头部配置按访客实际请求的路径判断（守卫改写之前，server/request-path.server.ts）
    return logged(request, () =>
      withRequestedPath(request, () =>
        gateSiteRequest(
          request,
          templateConfig,
          // 不属于本站的语言前缀已被改写到 404 路径，后续一律使用守卫传入的请求。
          // 跳转与预渲染页、站点图标已由项目闸门（server/project-gate.ts）在静态资源之前处理；
          // 这里的守卫只对动态请求生效（构建期预渲染请求不跳转）
          async (request) =>
            // 启用插件的 fetch 前置处理（plugins.worker.gen.ts）在网关与 Start 之前运行，返回 Response 即结束
            (await runPluginFetch(workerPlugins, request, env, ctx)) ??
            gatePublicApiRequest(request, templateConfig) ??
            indexNowKeyFile(request, templateConfig, env) ??
            // 公开每日运势页：匿名请求按参考日缓存（add-birth-profiles-daily-horoscope design D7）
            (await dailyPageCache(
              request,
              templateConfig.i18n.locales,
              {
                cache: !import.meta.env.DEV && !buildRequest ? workersCache() : undefined,
                waitUntil: (promise) => ctx.waitUntil(promise),
                version: __APP_VERSION__,
                // 缓存的整页 HTML 不带本次请求的 nonce，按内联脚本哈希补 CSP
                secure: (response) =>
                  withStaticSecurityHeaders(response, staticSecurity(request, env)),
              },
              async () =>
                localized(gateLocaleRequest(await gateAdminRequest(request, getWebRuntime()))),
            )) ??
            (await localized(gateLocaleRequest(await gateAdminRequest(request, getWebRuntime())))),
          { canonicalize: !buildRequest, prerender: Boolean(buildRequest) },
        ),
      ),
    )
  },
} satisfies ExportedHandler<Cloudflare.Env>)

// GET/HEAD 且 Accept 接受 HTML（没有 Accept、含 text/html 或任意类型）：可以渲染 404 页面
function wantsHtmlPage(request: Request): boolean {
  if (!['GET', 'HEAD'].includes(request.method)) return false
  const accept = request.headers.get('accept')
  return !accept || /(?:^|,)\s*(?:text\/html|\*\/\*)\s*(?:;|,|$)/i.test(accept)
}

function withHtmlAccept(request: Request): Request {
  const headers = new Headers(request.headers)
  headers.set('accept', 'text/html')
  return new Request(request, { headers })
}

/** 本隔离环境的缓存失败计数（跨请求累计） */
const cacheMonitor = createCacheFailureMonitor()

export default {
  fetch(request, env, ctx) {
    if (isAuthWorker(env)) return serveForwardedAuth(request, env, ctx)
    // 不信任入站的 x-request-id：可被客户端伪造，且会混入他人的检索结果
    // 内容正文按需读取经同一版本的静态资源（server/content-store.ts、server/content-assets.ts）
    bindContentAssets(env.ASSETS)
    const requestMeta = createCloudflareRequestMetadata(request)
    const context = { requestId: requestMeta.requestId, cfRay: requestMeta.cfRay }
    const nonce = crypto.randomUUID()
    const security = { ...staticSecurity(request, env), nonce }
    const afterResponse = createAfterResponse(ctx)
    const handled = withSecurityNonce(nonce, () =>
      withLogContext(context, async () => {
        try {
          // run_worker_first 覆盖的预渲染 HTML（含 /tarot 工具页）不按原始地址直接读取 ASSETS：
          // 项目闸门先做站点判定与跳转，再按 Host 读取本站页面（server/project-gate.ts）。
          const invalid = checkEnv(env)
          // 公开页面优先（public-site-availability）：项目闸门与命中的预渲染静态资源先于环境校验结果返回，
          // 静态 HTML 不使用运行时绑定；只有动态请求因校验失败返回 500。项目可用 staticFirst 关闭。
          const asset =
            (await staticDirectoryResponse(request, env.ASSETS)) ??
            (await responseBeforeRuntime(request, { env, envValid: !invalid }))
          if (asset) {
            const response = await withStaticSecurityHeaders(asset, security)
            response.headers.set('x-request-id', context.requestId)
            return response
          }
          const response =
            // 内部路径（`/_site`、`/_data`）在环境校验失败时同样是 404，不给 500（审查 #460 P2）
            (invalid && isInternalSitePath(new URL(request.url).pathname)
              ? new Response('Not Found', { status: 404, headers: { 'cache-control': 'no-store' } })
              : invalid) ??
            (await withWebRuntime(
              createCloudflareWebRuntime(
                env,
                requestMeta,
                ctx,
                accountSiteOf(request, templateConfig),
                authErrorUrl(request),
                afterResponse,
              ),
              () => worker.fetch(request, env, ctx),
            ))
          // WebSocket 升级（插件前置处理，如 Durable Object 连接）不能重新构造，原样返回
          if (response.status === 101) return response
          // 重定向与静态响应的 headers 可能只读，复制后再附请求 ID。
          const headers = withSecurityHeaders(response.headers, security)
          headers.set('x-request-id', context.requestId)
          // 5xx 不进任何缓存：框架的 server function 错误响应不带本次设置的响应头（如正文读取失败的 503，
          // server/content-store.ts），这里统一补上
          if (response.status >= 500 && !headers.has('cache-control'))
            headers.set('cache-control', 'no-store')
          // 分享结果链接与认证页不进索引（features/seo/robots-header.ts）
          const robots = responseRobotsTag(request.url)
          if (robots) headers.set('x-robots-tag', robots)
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          })
        } catch (error) {
          // 包装器已经捕获异常；返回无敏感细节的响应与请求 ID，便于管理员验收定位。
          log.error('http.unhandled', { error })
          if (error instanceof AppError) {
            const { status, body } = toErrorResponse(error)
            const headers = withSecurityHeaders({ 'x-request-id': context.requestId }, security)
            // 5xx 不进任何缓存（与上方动态响应一致）
            if (status >= 500) headers.set('cache-control', 'no-store')
            return Response.json(body, { status, headers })
          }
          const headers = withSecurityHeaders({ 'x-request-id': context.requestId }, security)
          headers.set('cache-control', 'no-store')
          return new Response('Internal Server Error', { status: 500, headers })
        } finally {
          afterResponse.start()
        }
      }),
    )
    if (isAuthPath(request)) finishAfterDisconnect(handled, ctx)
    return handled
  },
} satisfies ExportedHandler<Cloudflare.Env>

function isAuthPath(request: Request): boolean {
  return new URL(request.url).pathname.startsWith('/api/auth/')
}

/**
 * 访客中途断开时平台会取消还没做完的请求；登录、建号做到一半停下，授权码与验证码已经用掉，访客只能重来。
 * 交给 waitUntil 后断开也会做完，平台最多再等 30 秒
 * （https://developers.cloudflare.com/workers/runtime-apis/context/#waituntil ，2026-12-24 核对）。
 * web 与登录 Worker 各自登记：web 被取消时，它发往登录 Worker 的调用也会跟着断开。
 */
function finishAfterDisconnect(handled: Promise<Response>, ctx: ExecutionContext): void {
  ctx.waitUntil(handled.catch(() => {}))
}

/**
 * 登录 Worker 的入口：只接受 web 经服务绑定转来的登录请求，其余一律 404。请求走与 web 相同的处理流程；
 * 安全头与响应里的请求 ID 由 web 统一加，这里不加。日志沿用 web 生成的请求 ID，两边的日志可以对上。
 */
function serveForwardedAuth(
  incoming: Request,
  authEnv: Cloudflare.Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const handled = handleForwardedAuth(incoming, authEnv, ctx)
  finishAfterDisconnect(handled, ctx)
  return handled
}

async function handleForwardedAuth(
  incoming: Request,
  authEnv: Cloudflare.Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const forwarded = await openForwardedRequest(incoming, authEnv)
  if (!forwarded)
    return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } })
  const { request, env, requestId } = forwarded
  const requestMeta = { ...createCloudflareRequestMetadata(request), requestId }
  const afterResponse = createAfterResponse(ctx)
  return withLogContext({ requestId, cfRay: requestMeta.cfRay }, async () => {
    try {
      return (
        checkEnv(env) ??
        (await withWebRuntime(
          createCloudflareWebRuntime(
            env,
            requestMeta,
            ctx,
            accountSiteOf(request, templateConfig),
            authErrorUrl(request),
            afterResponse,
          ),
          () => worker.fetch(request as Parameters<typeof worker.fetch>[0], env, ctx),
        ))
      )
    } finally {
      afterResponse.start()
    }
  })
}

// 构建生成的静态 HTML 不带本次请求的 nonce，由 withStaticSecurityHeaders 按内联脚本哈希授权。
function staticSecurity(request: Request, env: Cloudflare.Env) {
  const url = new URL(request.url)
  return {
    https: url.protocol === 'https:',
    referrerPolicy: referrerPolicy(url),
    r2AccountId: env.R2_ACCOUNT_ID,
    sentryDsn: env.SENTRY_DSN,
    analyticsOrigin: plausibleSite(templateConfig.features.analytics, env)?.origin,
    clarity: Boolean(templateConfig.analytics.clarityProjectId.trim()),
    pvuv: pvuvSite(templateConfig.features.analytics, env) !== null,
  }
}

/** Workers 的默认缓存；本地 Node 测试等没有 Cache API 的环境返回 undefined（不缓存） */
function workersCache() {
  // DOM 的 CacheStorage 类型没有 Workers 的 `default`
  return typeof caches === 'undefined'
    ? undefined
    : (caches as unknown as { default: DailyCacheStore }).default
}

// 只记录方法与路径：查询串可能带令牌（魔法链接、重置密码等），路径里的令牌与 IndexNow 密钥由 reportedPath 遮掉
async function logged(request: Request, handle: () => Promise<Response>): Promise<Response> {
  const started = Date.now()
  const { method } = request
  const pathname = new URL(request.url).pathname
  const path = reportedPath(pathname)
  try {
    const handled = await handle()
    const response = isPublicApiPath(pathname) ? await normalizePublicApiNotFound(handled) : handled
    log.info('http.request', {
      method,
      path,
      status: response.status,
      durationMs: Date.now() - started,
    })
    return response
  } catch (error) {
    log.error('http.request', {
      method,
      path,
      status: error instanceof AppError ? error.status : 500,
      durationMs: Date.now() - started,
      error,
    })
    throw error
  }
}

// 交给 TanStack Start 的仍是原始地址，语言前缀由路由器的 rewrite 去掉（与 SSR 后的客户端一致）
function localized(request: Request): Promise<Response> {
  return localizeRequest(request, getWebRuntime(), () => startHandler(request))
}

/** Workers 的默认 Cache API；web 的 tsconfig 同时含 DOM 声明，`caches.default` 在此显式取用。 */
function edgeCache(): Cache {
  return (caches as unknown as { default: Cache }).default
}

/** CF bindings 仅在入口装配；getter 保证公开页降级时不提前创建认证/数据库资源。 */
function createCloudflareWebRuntime(
  env: Cloudflare.Env,
  requestMeta: RequestMetadata,
  ctx: ExecutionContext,
  site: SiteId,
  errorUrl: string,
  afterResponse: AfterResponse,
): WebRuntime {
  const config = {
    ...parseAuthEnv(env, templateConfig),
    TURNSTILE_SITE_KEY: env.TURNSTILE_SITE_KEY,
    PLAUSIBLE_DOMAIN: env.PLAUSIBLE_DOMAIN,
    PLAUSIBLE_HOST: env.PLAUSIBLE_HOST,
    PLAUSIBLE_SITES: env.PLAUSIBLE_SITES,
    PVUV_SITE: env.PVUV_SITE,
    PVUV_SITES: env.PVUV_SITES,
    INDEXNOW_KEY: env.INDEXNOW_KEY,
    PAYMENT_MODE: env.PAYMENT_MODE,
    SENTRY_ENVIRONMENT: env.SENTRY_ENVIRONMENT,
    AI_FAULT_INJECTION: env.AI_FAULT_INJECTION,
    UI_PREVIEW: env.UI_PREVIEW,
    ...(env.STRIPE_SECRET_KEY === undefined ? {} : { STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY }),
    ...(env.STRIPE_WEBHOOK_SECRET === undefined
      ? {}
      : { STRIPE_WEBHOOK_SECRET: env.STRIPE_WEBHOOK_SECRET }),
    ...(env.PAYPAL_CLIENT_ID === undefined ? {} : { PAYPAL_CLIENT_ID: env.PAYPAL_CLIENT_ID }),
    ...(env.PAYPAL_CLIENT_SECRET === undefined
      ? {}
      : { PAYPAL_CLIENT_SECRET: env.PAYPAL_CLIENT_SECRET }),
    ...(env.PAYPAL_WEBHOOK_ID === undefined ? {} : { PAYPAL_WEBHOOK_ID: env.PAYPAL_WEBHOOK_ID }),
  }
  const databases = createCloudflareDatabase(env)
  const files = createCloudflareStorage(env)
  // 缓存读写连续失败时发运营通知（每类每天一条，不带键名）；计数跨请求在本隔离环境里累计
  const alertQueue = env.EVENTS_QUEUE && createCloudflareQueue(env.EVENTS_QUEUE)
  const cache = monitorKeyValueStore(
    createCloudflareKv(env.CACHE),
    cacheMonitor,
    cacheAlertSender(
      alertQueue && {
        send: (message, options) => alertQueue.send(message as OperationsQueueMessage, options),
      },
    ),
    (pending) => ctx.waitUntil(pending),
  )
  const rateLimiter = createCloudflareRateLimiter(env)
  const queue = createCloudflareQueue(env.EMAIL_QUEUE)
  const workersAi = env.AI
  const createAuth = (
    db: Database,
    authCache: KeyValueStore = cache,
    signInTasks?: AfterResponse,
  ) => {
    const queued = createQueueAuthEmailSender({
      queue,
      site,
      appName: (locale) => siteBrandName(templateConfig, site, locale),
      // 邀请链接用账户所在站点的域名（生产 APP_URL 是西方站；预览与本地保留 APP_URL）
      appUrl: siteOrigin(site, new URL(config.APP_URL), templateConfig),
      resolveLocale: userLocaleByEmail(db, site),
    })
    // 本地调试行为与旧接线一致；生产队列消息不写入日志。
    const sendEmail: SendAuthEmail = import.meta.env.DEV
      ? async (email: AuthEmail) => {
          console.log('[dev] auth email', email)
          await queued(email)
        }
      : queued
    return createWebAuth(config, db, {
      site,
      cache: authCache,
      rateLimiter,
      clientIp: requestMeta.clientIp,
      hosts: siteHosts(templateConfig, config.APP_URL),
      errorUrl,
      sendEmail,
      ...(signInTasks && { afterResponse: signInTasks }),
      ...(files.shareCards && {
        cleanupShareCards: createShareCardInvalidator(files.shareCards, cache)
          .cleanupWorkspaceShareCards,
      }),
      deletionSteps: [
        ...createBillingDeletionSteps(config, db, cache),
        workspaceContentDeletionStep,
      ],
      onUserSignedUp: createSignUpRecorder({
        db,
        queue: env.EVENTS_QUEUE && createCloudflareQueue(env.EVENTS_QUEUE),
        clientIp: requestMeta.clientIp,
        entry: (headers) => unlockSignupEntry(config.BETTER_AUTH_SECRET, headers),
      }),
      beforeUserCreate: async (user, headers) => {
        try {
          await assertSignupAdmission(
            {
              db,
              config: templateConfig,
              secret: config.BETTER_AUTH_SECRET,
            },
            user.email,
            headers,
          )
        } catch (error) {
          if (error instanceof AppError)
            throw APIError.from('FORBIDDEN', { code: error.code, message: error.message })
          throw error
        }
      },
    })
  }
  let auth: ReturnType<typeof createAuth> | undefined
  const textConfig = loadEnv(env, webEnvSchema)
  const background = createCloudflareBackgroundTasks(ctx)
  const shareRenderer = shareRendererBinding(env)
  const authWorker = authWorkerBinding(env)
  const runtime: WebRuntime = {
    background,
    config,
    site,
    cache,
    rateLimiter,
    requestMeta,
    observability: { enabled: sentryEnabled(env), captureError: captureServerError },
    files: { available: true, value: files },
    // 分享卡在独立的渲染 Worker 里渲染（服务绑定 SHARE_RENDERER，docs/share-cards.md）；web 包不含 satori / resvg / 字体。
    // 绑定缺失（例如新环境还没部署渲染 Worker）时只有卡片地址返回 503，其他页面不受影响。
    // 调用端按需加载：首页与其他路由的闭包不含分享卡版式、字体登记与调用端（check-home-bundle 守着）
    shareCardRenderer: shareRenderer
      ? {
          available: true,
          value: () =>
            import('./features/share-cards/renderer.ts').then((module) =>
              module.remoteShareCardRenderer(shareRenderer),
            ),
        }
      : { available: false },
    pluginStatus: pluginBindingStatus(env),
    ...(env.CF_VERSION_METADATA?.id && { workerVersionId: env.CF_VERSION_METADATA.id }),
    // 分享卡片的数据中心级缓存；写入放进 waitUntil，不阻塞本次响应。
    shareCardCache: {
      available: true,
      value: {
        match: (url) => edgeCache().match(url),
        put: async (url, response) => {
          ctx.waitUntil(edgeCache().put(url, response))
        },
      },
    },
    emailQueue: { available: true, value: queue },
    // 与 apps/jobs 的 EMAIL_TRANSPORT 保持一致；未设置或取值不认识时按 log 处理，宁可不提邮件
    emailTransport:
      env.EMAIL_TRANSPORT === 'resend' || env.EMAIL_TRANSPORT === 'cloudflare'
        ? env.EMAIL_TRANSPORT
        : 'log',
    eventsQueue: env.EVENTS_QUEUE
      ? { available: true, value: createCloudflareQueue(env.EVENTS_QUEUE) }
      : { available: false },
    ai: {
      available: true,
      value: {
        config: {
          AI_FAULT_INJECTION: env.AI_FAULT_INJECTION,
          SENTRY_ENVIRONMENT: env.SENTRY_ENVIRONMENT,
          AI_TEXT_EGRESS: textConfig.AI_TEXT_EGRESS ?? 'gateway',
          OPENAI_BASE_URL: textConfig.OPENAI_BASE_URL,
          AI_GATEWAY_ACCOUNT_ID: env.AI_GATEWAY_ACCOUNT_ID,
          AI_GATEWAY_ID: env.AI_GATEWAY_ID,
          AI_GATEWAY_TOKEN: env.AI_GATEWAY_TOKEN,
          OPENAI_API_KEY: env.OPENAI_API_KEY,
          ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY,
          GOOGLE_API_KEY: env.GOOGLE_API_KEY,
          DEEPSEEK_API_KEY: env.DEEPSEEK_API_KEY,
          OPENROUTER_API_KEY: env.OPENROUTER_API_KEY,
          ...(env.FAL_KEY === undefined ? {} : { FAL_KEY: env.FAL_KEY }),
          ...(env.MEDIA_WEBHOOK_SECRET === undefined
            ? {}
            : { MEDIA_WEBHOOK_SECRET: env.MEDIA_WEBHOOK_SECRET }),
          ...(env.KIE_API_KEY === undefined ? {} : { KIE_API_KEY: env.KIE_API_KEY }),
          ...(env.KIE_WEBHOOK_SECRET === undefined
            ? {}
            : { KIE_WEBHOOK_SECRET: env.KIE_WEBHOOK_SECRET }),
          ...(env.REPLICATE_API_TOKEN === undefined
            ? {}
            : { REPLICATE_API_TOKEN: env.REPLICATE_API_TOKEN }),
          ...(env.REPLICATE_WEBHOOK_SECRET === undefined
            ? {}
            : { REPLICATE_WEBHOOK_SECRET: env.REPLICATE_WEBHOOK_SECRET }),
        },
        workersAi: workersAi
          ? { available: true, value: { run: (model, params) => workersAi.run(model, params) } }
          : { available: false },
        background,
        workflow: createPluginAiWorkflow(workerPlugins, env),
        downloadFile: {
          available: true,
          value: (input) => getFileDownload(databases.business(), files, input),
        },
      },
    },
    get db() {
      return databases.business()
    },
    get publicDb() {
      return databases.public()
    },
    get auth() {
      auth ??= createAuth(databases.business(), cache, afterResponse)
      return auth
    },
    createAuth: (db, authCache) => createAuth(db, authCache),
    handleAuthRequest: (request) =>
      authWorker && runsNearDatabase(request)
        ? forwardToAuthWorker(authWorker, request, env, requestMeta.requestId)
        : handleAuthRequest(request, runtime),
  }
  return runtime
}
