import { createFileRoute } from '@tanstack/react-router'
import { createPaymentRuntime } from '@xuanxue/billing'
import { requireCapability } from '@xuanxue/platform'
import { AppError } from '@xuanxue/shared'
import { handleBillingWebhook } from '../../../../features/billing/webhook-http.ts'
import { getWebRuntime } from '../../../../server/runtime.ts'
import { templateConfig } from '../../../../server/template-config.ts'

export const Route = createFileRoute('/api/billing/webhooks/$provider')({
  server: {
    handlers: {
      POST: ({ request, params }) => handlePaymentWebhook(request, params.provider),
    },
  },
})

export async function handlePaymentWebhook(request: Request, providerId: string) {
  if (!templateConfig.billing.enabled) return new Response('Not Found', { status: 404 })
  if (providerId !== 'stripe' && providerId !== 'paypal')
    return new Response('Not Found', { status: 404 })
  // 未在 template.config 启用的付款方式（如关闭中的 PayPal）不处理回调，也不发「未配置」告警
  if (!(templateConfig.billing.providers as readonly string[]).includes(providerId))
    return new Response('Not Found', { status: 404 })
  try {
    const web = getWebRuntime()
    const db = web.db
    const runtime = createPaymentRuntime(web.config, templateConfig.billing.providers, {
      appId: templateConfig.billing.appId,
      cache: web.cache,
      db,
    })
    // 回调被拒告警放到应答之后：Cloudflare 入口的后台任务挂在 AI 运行时能力上，未注入时同步等待
    const background = web.ai?.available ? web.ai.value.background : undefined
    return await handleBillingWebhook(request, providerId, {
      db,
      providers: runtime.providers,
      queue: requireCapability(web.eventsQueue, 'Events queue'),
      cache: web.cache,
      ...(background
        ? { waitUntil: (promise: Promise<unknown>) => background.waitUntil(promise) }
        : {}),
      subscriptionCreditGraceHours: templateConfig.billing.subscriptionCreditGraceHours,
    })
  } catch (error) {
    if (error instanceof AppError && error.status === 503)
      return new Response('Payments unavailable', { status: 503 })
    throw error
  }
}
