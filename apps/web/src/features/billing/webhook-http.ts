import {
  type BillingProviders,
  billingErrorDiagnostics,
  createBillingEventHandler,
  createCompensationFailureHandler,
  processWebhook,
  WebhookVerificationError,
} from '@xuanxue/billing'
import type { Database, PaymentProviderId } from '@xuanxue/db'
import type { KeyValueStore, QueueProducer } from '@xuanxue/platform'
import { log, withRequestId } from '@xuanxue/shared/log'
import { enqueueServerAnalytics } from '../analytics/server.ts'
import { enqueueOperations } from '../notifications/operations.ts'

export async function handleBillingWebhook(
  request: Request,
  providerId: string,
  options: {
    db: Database
    subscriptionCreditGraceHours: number
    providers: BillingProviders
    queue: Pick<QueueProducer<unknown>, 'send'>
    /** 回调被拒告警的当日合并记号；缺省时每次被拒都入队（由运营通知按事件去重） */
    cache?: Pick<KeyValueStore, 'get' | 'put'>
  },
) {
  if (providerId !== 'stripe' && providerId !== 'paypal')
    return new Response('Not Found', { status: 404 })
  const provider = options.providers[providerId as PaymentProviderId]
  if (!provider) return new Response('Payments unavailable', { status: 503 })
  const rawBody = await request.text()
  if (new TextEncoder().encode(rawBody).length > 1_048_576)
    return new Response('Payload too large', { status: 413 })
  try {
    JSON.parse(rawBody)
  } catch {
    return new Response('Invalid payload', { status: 400 })
  }
  try {
    const result = await processWebhook({
      db: options.db,
      provider,
      request,
      rawBody,
      ...createBillingEventHandler({
        db: options.db,
        providers: options.providers,
        subscriptionCreditGraceHours: options.subscriptionCreditGraceHours,
      }),
      onFailure: createCompensationFailureHandler(options.db),
      notify: async ({ delivery, events }) => {
        const operations = (events ?? []).flatMap((event) =>
          event.type === 'payment.succeeded'
            ? [
                {
                  event: 'payment.succeeded' as const,
                  sourceId: `${event.provider}:${event.payment.providerPaymentId}`,
                  ...(event.payment.metadata
                    ? { workspaceId: event.payment.metadata.workspaceId }
                    : {}),
                  amount: event.payment.amount,
                  currency: event.payment.currency,
                },
              ]
            : [],
        )
        // 计费后处理消息保持原样，投递失败沿用原有管线的失败状态与恢复机制。
        await options.queue.send(withRequestId({ v: 1, deliveryId: delivery.id }))
        // 运营通知单独成消息：投递或推送失败只记日志 / 按自身重试，不影响计费后处理与回调结果。
        for (const operation of operations)
          await enqueueOperations({ send: (message) => options.queue.send(message) }, operation)
        // 只有验签并提交后的服务商事件才产生 payment_success；消费者按支付单去重。
        for (const event of events ?? [])
          if (event.type === 'payment.succeeded' && event.payment.status === 'succeeded')
            await enqueueServerAnalytics(options.queue, {
              event: 'payment_success',
              provider: event.provider,
              providerPaymentId: event.payment.providerPaymentId,
            })
      },
    })
    // DB failure must trigger platform retry. Queue failure is recovered from the durable row by Jobs.
    // 不可重试的失败（如币种不符）已记录为 failed 行并告警，应答 200 以免服务商无限重投。
    if (result.status === 'failed') {
      const retryable = result.retryable !== false
      log.error('billing.webhook_failed', {
        provider: providerId,
        deliveryId: result.delivery?.id,
        stage: 'process',
        error: result.error,
        retryable,
        ...result.diagnostics,
      })
      if (result.delivery)
        await enqueueOperations(
          { send: (message) => options.queue.send(message) },
          {
            event: 'webhook.failed',
            sourceId: `${result.delivery.id}:${result.delivery.attempts}`,
          },
        )
      if (!retryable) return Response.json({ received: true })
      return new Response('Processing failed', { status: 500 })
    }
    log.info('billing.webhook_processed', {
      provider: providerId,
      deliveryId: result.delivery?.id,
      status: result.status,
      ...('notification' in result ? { notification: result.notification?.status } : {}),
    })
    return Response.json({ received: true })
  } catch (error) {
    // 只记录脱敏后的类型、状态码、错误码与消息，便于不开实时 tail 也能区分权限、验签与登记失败。
    // 外层异常发生在业务处理之前：验签失败为 verify，其余（规范化、登记）归为 intake。
    const diagnostics = billingErrorDiagnostics(error)
    const stage = error instanceof WebhookVerificationError ? 'verify' : 'intake'
    if (error instanceof WebhookVerificationError)
      log.warn('billing.webhook_rejected', {
        provider: providerId,
        stage: 'verify',
        ...diagnostics,
      })
    else
      log.error('billing.webhook_failed', { provider: providerId, stage: 'intake', ...diagnostics })
    // 回调没有入库：PayPal 已扣款的订单不会自动发积分，告警提醒检查回调配置。
    // 不带签名头的请求不是平台发的（扫描器等），只记日志不告警。
    if (hasSignature(request, providerId)) await alertRejected(options, providerId, stage)
    return new Response(
      error instanceof WebhookVerificationError ? 'Invalid signature' : 'Processing failed',
      { status: error instanceof WebhookVerificationError ? 400 : 500 },
    )
  }
}

/** 平台回调一定带的签名头：PayPal 的 transmission 签名、Stripe 的 Stripe-Signature */
function hasSignature(request: Request, providerId: string) {
  return Boolean(
    request.headers.get(providerId === 'paypal' ? 'paypal-transmission-sig' : 'stripe-signature'),
  )
}

/** 回调被拒告警的合并窗口：同一服务商、同一阶段、同一 UTC 日只入队一次 */
const REJECTED_ALERT_TTL_SECONDS = 2 * 86_400

/**
 * 回调被拒告警：请求未经验证，不带任何请求内容。合并用 KV 记号（不依赖可能正出故障的数据库）：
 * 当天已入队就跳过，入队成功才写记号，入队失败下次被拒时重试；KV 不可用时每次被拒都入队，
 * 由运营通知按「事件 + sourceId」去重。告警失败不改变回调应答。
 */
async function alertRejected(
  options: {
    queue: Pick<QueueProducer<unknown>, 'send'>
    cache?: Pick<KeyValueStore, 'get' | 'put'>
  },
  providerId: string,
  stage: 'verify' | 'intake',
) {
  const sourceId = `${providerId}:${stage}:${new Date().toISOString().slice(0, 10)}`
  const key = `ops:webhook.rejected:${sourceId}`
  try {
    if (await options.cache?.get(key).catch(() => null)) return
    await options.queue.send(
      withRequestId({ v: 1, operations: [{ event: 'webhook.rejected', sourceId }] }),
    )
    await options.cache
      ?.put(key, '1', { expirationTtl: REJECTED_ALERT_TTL_SECONDS })
      .catch(() => {})
  } catch {
    log.warn('operations.enqueue_failed', { event: 'webhook.rejected', provider: providerId })
  }
}
