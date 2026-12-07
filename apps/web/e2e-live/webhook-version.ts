import { STRIPE_WEBHOOK_EVENTS } from '@xuanxue/billing/stripe-webhook-events'
import { STRIPE_API_VERSION } from '../../../packages/billing/src/stripe/client.ts'

// 网站只认代码锁定的 STRIPE_API_VERSION 生成的通知，其他版本的通知一律拒收、不入账。
// 验收前先确认通知来源的版本一致，版本不对时直接停下并说明改走哪条路径，而不是跑到一半等不到入账。

/** 预发路径：Stripe 测试模式端点必须按锁定版本建（POST /v1/webhook_endpoints 带 api_version），后台新建常常只能选账户默认版本 */
export const STAGING_PATH_HINT = `Run against staging instead: STAGING_URL=<staging origin> STAGING_READONLY_DATABASE_URL=… STRIPE_SECRET_KEY=sk_test_… pnpm --filter @xuanxue/web exec playwright test -c playwright.stripe.config.ts (the staging test-mode endpoint must be created with api_version=${STRIPE_API_VERSION})`

/** `stripe listen` 就绪行里的 API 版本（「Ready! You are using Stripe API Version [x]…」）；没有时返回 null */
export function listenApiVersion(output: string): string | null {
  return output.match(/API Version \[([0-9a-z.-]+)\]/i)?.[1] ?? null
}

/** 本地路径：stripe listen 只能用 --latest（不能指定版本），最新版本与锁定版本不同时本地回调全部被拒 */
export function listenVersionProblem(version: string | null): string | null {
  if (version === STRIPE_API_VERSION) return null
  return `stripe listen forwards events as ${version ?? 'an unknown API version'}, but the app only accepts ${STRIPE_API_VERSION}; local callbacks would be rejected. ${STAGING_PATH_HINT}`
}

export interface TestEndpoint {
  id: string
  url: string
  status: string
  livemode: boolean
  api_version: string | null
  enabled_events: readonly string[]
}

/** 预发路径：恰好一个启用的测试模式端点指向 staging，版本与锁定版本一致，事件齐全 */
export function stagingEndpointProblems(
  endpoints: readonly TestEndpoint[],
  stagingUrl: string,
): string[] {
  const url = new URL('/api/billing/webhooks/stripe', stagingUrl).href
  const enabled = endpoints.filter(
    (endpoint) => !endpoint.livemode && endpoint.url === url && endpoint.status === 'enabled',
  )
  if (enabled.length !== 1)
    return [
      `Expected exactly one enabled test-mode Stripe endpoint for ${url}, found ${enabled.length}`,
    ]
  const [endpoint] = enabled as [TestEndpoint]
  const problems: string[] = []
  if (endpoint.api_version !== STRIPE_API_VERSION)
    problems.push(
      `${endpoint.id}: API version ${endpoint.api_version ?? '(account default)'} must be ${STRIPE_API_VERSION}; recreate it via the API with api_version=${STRIPE_API_VERSION}`,
    )
  const events = new Set(endpoint.enabled_events)
  const missing = events.has('*') ? [] : STRIPE_WEBHOOK_EVENTS.filter((event) => !events.has(event))
  if (missing.length) problems.push(`${endpoint.id}: missing events ${missing.join(', ')}`)
  return problems
}

/**
 * 按完整行读 `stripe listen` 的输出：输出可能被拆成任意多块，就绪行（含版本）只在换行到达后才交给判断，
 * 版本号不会因为被拆开而误判。返回第一条就绪行；还没有时返回 null。
 */
export function readyLineReader() {
  let buffer = ''
  return (chunk: string): string | null => {
    buffer += chunk
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() ?? ''
    return lines.find((line) => line.includes('Ready!')) ?? null
  }
}
