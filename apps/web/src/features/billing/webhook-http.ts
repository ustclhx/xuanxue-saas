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
    /** 回调被拒告警的当日合并记号（KV）；缺省或不可用时按实例限一次 */
    cache?: Pick<KeyValueStore, 'get' | 'put' | 'delete'>
    /** 告警放到应答之后执行（Workers 的 waitUntil），不拖慢回调应答；缺省时等待完成 */
    waitUntil?: (promise: Promise<unknown>) => void
  },
) {
  if (providerId !== 'stripe' && providerId !== 'paypal')
    return new Response('Not Found', { status: 404 })
  const provider = options.providers[providerId as PaymentProviderId]
  if (!provider) {
    // 服务商未配置（如缺 webhook ID 或签名密钥）：应答不变；带签名头的平台回调提醒检查配置
    if (hasSignature(request, providerId)) await alertRejected(options, providerId, 'unconfigured')
    return new Response('Payments unavailable', { status: 503 })
  }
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
    if (result.status === 'foreign') {
      log.info('billing.webhook_foreign', {
        provider: providerId,
        eventType: result.type,
        providerEventId: result.providerEventId,
        app: result.app,
      })
      return Response.json({ received: true })
    }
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
            sourceId: `${result.delivery.id}:${new Date().toISOString().slice(0, 10)}`,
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
/** 本实例已入队的合并键：KV 不可用或读到旧值时，每个实例每个键也最多入队一次 */
const enqueuedInIsolate = new Set<string>()

/**
 * 回调被拒告警：请求未经核实（签名头可以伪造），告警只说明「收到未经核实的被拒回调」，不带请求内容。
 * 合并不依赖数据库，且有上限：先查本实例记录与 KV，入队前先写 KV 与本实例记录占位，入队失败再撤销占位、
 * 下次被拒时重试。KV 不可用时只受本实例记录约束（每实例每键一条）。放在应答之后执行，不改应答。
 */
async function alertRejected(
  options: {
    queue: Pick<QueueProducer<unknown>, 'send'>
    cache?: Pick<KeyValueStore, 'get' | 'put' | 'delete'>
    waitUntil?: (promise: Promise<unknown>) => void
  },
  providerId: string,
  stage: 'verify' | 'intake' | 'unconfigured',
) {
  const sourceId = `${providerId}:${stage}:${new Date().toISOString().slice(0, 10)}`
  const key = `ops:webhook.rejected:${sourceId}`
  if (enqueuedInIsolate.has(key)) return
  enqueuedInIsolate.add(key)
  const work = (async () => {
    try {
      if (await options.cache?.get(key).catch(() => null)) return
      await options.cache
        ?.put(key, '1', { expirationTtl: REJECTED_ALERT_TTL_SECONDS })
        .catch(() => {})
      await options.queue.send(
        withRequestId({ v: 1, operations: [{ event: 'webhook.rejected', sourceId }] }),
      )
    } catch {
      // 入队失败：撤销占位，下次被拒时重试
      enqueuedInIsolate.delete(key)
      await options.cache?.delete(key).catch(() => {})
      log.warn('operations.enqueue_failed', { eventName: 'webhook.rejected', provider: providerId })
    }
  })()
  if (options.waitUntil) options.waitUntil(work)
  else await work
}

/** 仅供测试：清空本实例的合并记录 */
export function resetRejectedAlertMemo() {
  enqueuedInIsolate.clear()
}
