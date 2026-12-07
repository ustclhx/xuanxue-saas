import { stagingUrl } from './live-env.ts'
import { stripeApi } from './stripe-test-clock.ts'
import { stagingEndpointProblems, type TestEndpoint } from './webhook-version.ts'

// 预发验收的 globalSetup：通知由 Stripe 测试模式端点直接投递到 staging。开跑前只读核对这个端点的 API 版本与事件，
// 版本不一致时通知会被网站拒收、积分不到账，用例只会超时。只读，不建、不改端点。
export default async function globalSetup() {
  if (!stagingUrl) throw new Error('STAGING_URL is required for the staging acceptance path')
  const list = await stripeApi<{ data: TestEndpoint[]; has_more: boolean }>(
    'GET',
    'webhook_endpoints',
    { limit: 100 },
  )
  if (list.has_more) throw new Error('More than 100 Stripe test-mode endpoints; clean up first')
  const problems = stagingEndpointProblems(list.data, stagingUrl)
  if (problems.length) throw new Error(problems.join('\n'))
}
