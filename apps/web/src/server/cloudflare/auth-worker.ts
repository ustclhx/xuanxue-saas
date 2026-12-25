// 登录 Worker（openspec move-sign-in-near-database）：web 的同一份构建产物再部署一份，用 `placement.region` 固定在数据库旁边，
// 只经 web 的服务绑定 AUTH_NEAR_DB 调用。登录、注册要串行查库几十次，在访客附近执行时每次都跨洋；转过去后跨洋只走一趟。
//
// 平台限制（https://developers.cloudflare.com/workers/configuration/placement/ ，2026-12-24 核对）：放置只对默认导出的 fetch 生效，
// RPC 与具名入口仍在调用方所在地执行，跨机房时 ctx.props 也不传。所以原请求整个装进一次内部 POST 的正文：
// 第一行是 JSON（ForwardedMeta），换行之后是原请求正文的原始字节。
// - 访客 IP、Host、Cookie、国家等请求头都在 JSON 里，不受中间一跳增删请求头的影响，也不进平台的请求日志；
// - 登录要用的密钥由 web 随请求带去，登录 Worker 自己不保存：密钥只有 web 一份，轮换不会漏改；
//   没有密钥的调用方即使碰到登录 Worker，也做不成任何事；
// - 防刷检查（限流与人机验证）由 web 转发前做完，用 JSON 里的 checked 告诉登录 Worker 不再重复。登录 Worker 的请求散在很多
//   运行实例上，限流计数各算各的，在那里检查基本拦不住（packages/auth/src/protection.ts 开头）。
// 改格式时先发布同时接受新旧两版的登录 Worker：发布途中、只回滚 web 时，两边会是不同版本。

import { RATE_LIMITED_AUTH_PATHS, TWO_FACTOR_SIGN_IN_PATHS } from '@xuanxue/auth'

const FORWARD_VERSION = 1
/** 只用来满足「必须是完整地址」，不会被解析；真正的地址在 ForwardedMeta.url */
const FORWARD_URL = 'https://auth-worker.internal/'
const AUTH_BASE = '/api/auth'

/** 登录、注册用到的密钥；缺了必需的，登录 Worker 的 checkEnv 会报出变量名并返回 500 */
const FORWARDED_SECRETS = [
  'BETTER_AUTH_SECRET',
  'BOOTSTRAP_ADMIN_EMAILS',
  'GITHUB_CLIENT_ID',
  'GITHUB_CLIENT_SECRET',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'SENTRY_DSN',
  'TURNSTILE_SECRET_KEY',
] as const satisfies readonly (keyof Cloudflare.Env)[]

type ForwardedSecrets = Partial<Record<(typeof FORWARDED_SECRETS)[number], string>>

interface ForwardedMeta {
  readonly v: typeof FORWARD_VERSION
  readonly requestId: string
  readonly url: string
  readonly method: string
  readonly headers: [string, string][]
  readonly secrets: ForwardedSecrets
  /** web 已做完防刷检查。没有这个标记（旧版 web 转来的）时登录 Worker 自己检查 */
  readonly checked?: boolean
}

/**
 * 转到数据库旁边执行的接口：
 * - 会扣防刷额度的认证接口，清单直接取自 packages/auth 的防刷规则，加接口自动跟上；
 *   两步验证的第二步除外：带着会话提交时要先核对会话（封禁、模拟登录直接拒绝，不扣额度）再做防刷检查，
 *   而防刷检查在 web 做，所以整个接口留在 web，先后与错误码才和没有登录 Worker 时一样。
 *   代价是开了两步验证的项目第二步仍要跨洋查库；
 * - 登录、注册、第三方登录回调里不扣额度的（发起第三方登录、回调）；
 * - 只回答「可用」的 /ok（发布后核对这条链路）。
 * 其余认证接口（改资料、切换空间、退出等）在访客附近执行。这边改写的会话副本在访客附近最多 60 秒后才更新，
 * 读副本时以数据库为准（packages/auth/src/session.ts），不会读到旧状态。
 */
export function runsNearDatabase(request: Request): boolean {
  const path = authPath(request)
  return acceptedFromWeb(path) && !TWO_FACTOR_SIGN_IN_PATHS.some((item) => item === path)
}

function authPath(request: Request): string {
  const { pathname } = new URL(request.url)
  return pathname.startsWith(`${AUTH_BASE}/`) ? pathname.slice(AUTH_BASE.length) : ''
}

/** 登录 Worker 接受的接口：比现在转发的多两步验证第二步，只回滚 web 时旧版仍会转来 */
function acceptedFromWeb(path: string): boolean {
  return (
    /^\/(?:sign-in|sign-up|callback)\/./.test(path) ||
    RATE_LIMITED_AUTH_PATHS.has(path) ||
    path === '/ok'
  )
}

/** 没有绑定（本地开发、登录 Worker 自己）时返回 undefined，登录在当前 Worker 里执行 */
export function authWorkerBinding(env: Cloudflare.Env): Pick<Fetcher, 'fetch'> | undefined {
  return typeof env.AUTH_NEAR_DB?.fetch === 'function' ? env.AUTH_NEAR_DB : undefined
}

/** 本次部署是否是登录 Worker；这个变量只由 scripts/deploy/auth-worker-config.mjs 写入，web 的配置里不许出现 */
export function isAuthWorker(env: Pick<Cloudflare.Env, 'AUTH_WORKER'>): boolean {
  return env.AUTH_WORKER === 'true'
}

/**
 * 先做入口检查，通过才把原请求交给登录 Worker；不通过时直接返回检查给出的响应。检查是必填参数，没有不检查就转发的写法。
 * 调用失败时直接抛出（与今天查库中断一样返回 500），不在本地重做：
 * 分不清对方有没有执行过，而授权码、验证码都只能用一次。
 */
export async function forwardToAuthWorker(
  worker: Pick<Fetcher, 'fetch'>,
  request: Request,
  env: Cloudflare.Env,
  requestId: string,
  check: (request: Request) => Promise<Response | null>,
): Promise<Response> {
  // 正文只读一次：检查与转发用同一份字节
  const bytes = await request.arrayBuffer()
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD'
  const blocked = await check(
    new Request(request.url, {
      method: request.method,
      headers: request.headers,
      ...(hasBody && { body: bytes }),
      redirect: 'manual',
    }),
  )
  if (blocked) return blocked
  const secrets: ForwardedSecrets = {}
  for (const name of FORWARDED_SECRETS) {
    const value = env[name]
    if (value !== undefined) secrets[name] = value
  }
  const meta: ForwardedMeta = {
    v: FORWARD_VERSION,
    requestId,
    url: request.url,
    method: request.method,
    headers: [...request.headers],
    secrets,
    checked: true,
  }
  const started = Date.now()
  const response = await worker.fetch(FORWARD_URL, {
    method: 'POST',
    // JSON.stringify 会转义换行，第一个换行符一定是分隔符
    body: new Blob([`${JSON.stringify(meta)}\n`, bytes]),
    // 回调用 302 带着登录 Cookie 跳回页面，必须原样交给浏览器，不能在这里跟随
    redirect: 'manual',
  })
  const headers = new Headers(response.headers)
  // 平台标出的执行机房（如 remote-IAD）；随耗时写进 Server-Timing，验收时直接看响应头
  const placement = headers.get('cf-placement')
  headers.delete('cf-placement')
  headers.append(
    'server-timing',
    `auth;dur=${Date.now() - started}${placement && /^[\w-]+$/.test(placement) ? `;desc="${placement}"` : ''}`,
  )
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

/** 登录 Worker 收到的内部请求；不是 web 按约定发来的返回 null */
export async function openForwardedRequest(
  incoming: Request,
  env: Cloudflare.Env,
): Promise<{
  request: Request
  env: Cloudflare.Env
  requestId: string
  checked: boolean
} | null> {
  if (incoming.method !== 'POST') return null
  const bytes = new Uint8Array(await incoming.arrayBuffer())
  const end = bytes.indexOf(10)
  if (end < 0) return null
  let meta: ForwardedMeta
  try {
    meta = JSON.parse(new TextDecoder().decode(bytes.subarray(0, end)))
  } catch {
    return null
  }
  if (meta?.v !== FORWARD_VERSION || !meta.secrets?.BETTER_AUTH_SECRET) return null
  const hasBody = meta.method !== 'GET' && meta.method !== 'HEAD'
  const request = new Request(meta.url, {
    method: meta.method,
    headers: meta.headers,
    ...(hasBody && { body: bytes.subarray(end + 1) }),
    redirect: 'manual',
  })
  if (!acceptedFromWeb(authPath(request))) return null
  return {
    request,
    env: { ...env, ...meta.secrets },
    requestId: meta.requestId,
    checked: meta.checked === true,
  }
}
