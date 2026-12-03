// biome-ignore-all lint/plugin: 运营通知在后台跨空间消费，只访问系统审计标记与设置。
import { enabledCurrency, toMajor } from '@xuanxue/billing/currency'
import {
  auditLog,
  type Database,
  dbSettingStore,
  getSetting,
  operationsDelivery,
} from '@xuanxue/db'
import { AppError, isAppError } from '@xuanxue/shared'
import { log } from '@xuanxue/shared/log'
import { and, eq, sql } from 'drizzle-orm'

export interface OperationsEvent {
  event:
    | 'payment.succeeded'
    | 'refund.requested'
    | 'webhook.failed'
    | 'webhook.rejected'
    | 'payment.recovered'
    | 'payment.unrecorded'
    | 'reconciliation.failed'
    | 'queue.dead_letter'
    | 'ops.bulk_job.guard_tripped'
    | 'admin.step_up.rescue'
  sourceId: string
  workspaceId?: string
  amount?: number
  currency?: string
  /** 批量任务防护告警的计数（区间外行数等）；不含用户数据 */
  count?: number
}
export interface OperationsQueueMessage {
  v: 1
  operations: OperationsEvent[]
  requestId?: string
}

const events = new Set([
  'payment.succeeded',
  'refund.requested',
  'webhook.failed',
  'webhook.rejected',
  'payment.recovered',
  'payment.unrecorded',
  'reconciliation.failed',
  'queue.dead_letter',
  'ops.bulk_job.guard_tripped',
  'admin.step_up.rescue',
])
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** 附加字段是可选的，旧版 billing 消息仍由原消费者处理。 */
export function parseOperationsMessage(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const input = value as Record<string, unknown>
  if (
    input.v !== 1 ||
    !Array.isArray(input.operations) ||
    !input.operations.length ||
    input.operations.length > 20
  )
    return null
  const operations: OperationsEvent[] = []
  for (const entry of input.operations) {
    if (!entry || typeof entry !== 'object') return null
    const e = entry as Record<string, unknown>
    if (
      typeof e.event !== 'string' ||
      !events.has(e.event) ||
      typeof e.sourceId !== 'string' ||
      !/^[\w:.-]{1,256}$/.test(e.sourceId) ||
      (e.workspaceId !== undefined &&
        (typeof e.workspaceId !== 'string' || !uuid.test(e.workspaceId))) ||
      (e.amount !== undefined && (!Number.isSafeInteger(e.amount) || (e.amount as number) < 0)) ||
      (e.currency !== undefined &&
        (typeof e.currency !== 'string' || !/^[A-Za-z]{3}$/.test(e.currency))) ||
      (e.count !== undefined && (!Number.isSafeInteger(e.count) || (e.count as number) < 0))
    )
      return null
    operations.push({
      event: e.event as OperationsEvent['event'],
      sourceId: e.sourceId,
      ...(e.workspaceId === undefined ? {} : { workspaceId: e.workspaceId as string }),
      ...(e.amount === undefined ? {} : { amount: e.amount as number }),
      ...(e.currency === undefined ? {} : { currency: e.currency as string }),
      ...(e.count === undefined ? {} : { count: e.count as number }),
    })
  }
  const requestId =
    typeof input.requestId === 'string' && /^[\w-]{1,64}$/.test(input.requestId)
      ? input.requestId
      : undefined
  return { operations, requestId }
}

export interface OperationsChannels {
  telegramBotToken: string
  telegramChatId: string
  discordWebhookUrl: string
  webhookUrl: string
  webhookSecret: string
}
export async function readOperationsChannels(db: Database): Promise<OperationsChannels> {
  // 密钥不写 KV，只有发送端持有明文。
  const ctx = { store: dbSettingStore(db) }
  const [telegramBotToken, telegramChatId, discordWebhookUrl, webhookUrl, webhookSecret] =
    await Promise.all([
      getSetting(ctx, 'operations.telegramBotToken'),
      getSetting(ctx, 'operations.telegramChatId'),
      getSetting(ctx, 'operations.discordWebhookUrl'),
      getSetting(ctx, 'operations.webhookUrl'),
      getSetting(ctx, 'operations.webhookSecret'),
    ])
  // 与后台读取一致，保留数字形式 chat ID 的字符串契约。
  return {
    telegramBotToken,
    telegramChatId: String(telegramChatId),
    discordWebhookUrl,
    webhookUrl,
    webhookSecret,
  }
}
const labels = {
  'payment.succeeded': 'New payment',
  'refund.requested': 'New refund request',
  'webhook.failed': 'Webhook processing failed',
  // 回调进不了库（验签失败等）时付款只能靠补扣款任务向平台查询后入账，这条告警提醒先查回调配置
  'webhook.rejected':
    'Payment webhook rejected before processing (signature check or intake failed); check the webhook configuration. Paid PayPal orders are still recorded by the pending-capture job',
  'payment.recovered':
    'PayPal captured a payment but no payment webhook was recorded; the pending-capture job granted the credits. Check the PayPal webhook',
  'payment.unrecorded':
    'PayPal order may be paid but could not be recorded; the purchase stays pending. Manual check needed',
  'reconciliation.failed': 'Reconciliation failed',
  'queue.dead_letter': 'Events queue dead letter',
  'ops.bulk_job.guard_tripped': 'Bulk job guard tripped; nothing unsafe was deleted or sent',
  // 救援开关开启期间每次救援验证都通知：确认是本人操作，并提醒问题解决后删除 ADMIN_STEP_UP_RESCUE
  'admin.step_up.rescue':
    'Admin re-verified via rescue email code (ADMIN_STEP_UP_RESCUE is on); confirm it was expected and remove the switch when done',
}

export type OperationsChannel = 'telegram' | 'discord' | 'webhook'

const configured = (channel: OperationsChannel, channels: OperationsChannels) =>
  channel === 'telegram'
    ? Boolean(channels.telegramBotToken && channels.telegramChatId)
    : channel === 'discord'
      ? Boolean(channels.discordWebhookUrl)
      : Boolean(channels.webhookUrl)

/**
 * 通用 webhook 的 JSON 契约：结构化字段供接收端解析，text 与聊天渠道文案一致；id 供接收端去重。
 * 密钥可选：接收端地址已含凭据（如 Orca 的 /hooks/<id>/<钥匙>）时留空，不带 Authorization 头——
 * 同时带两份凭据会被 Orca 以 400 ambiguous_credential 拒收。
 */
function webhookRequest(channels: OperationsChannels, event: OperationsEvent, text: string) {
  const id = `${event.event}:${event.sourceId}`
  return {
    url: channels.webhookUrl,
    headers: {
      'content-type': 'application/json',
      ...(channels.webhookSecret ? { authorization: `Bearer ${channels.webhookSecret}` } : {}),
      'idempotency-key': id,
    },
    body: { v: 1, id, ...event, text },
  }
}

/** 运营通知的金额按币种指数换算为主单位（KRW 无小数）；不认识的币种保留最小单位并注明 */
export function operationsAmount(amount: number, currency: string | undefined): string {
  const code = enabledCurrency(currency)
  return code
    ? `${toMajor(amount, code)} ${code}`
    : `${amount} ${currency ?? ''} (minor units)`.trim()
}

/** 网络异常只暴露渠道和状态；异常文本可能带含 token 的请求 URL，不能透传。 */
export async function sendOperationsChannel(
  channel: OperationsChannel,
  channels: OperationsChannels,
  event: OperationsEvent,
  timeoutMs = 5000,
) {
  const text = [
    labels[event.event],
    `Reference: ${event.sourceId}`,
    ...(event.workspaceId ? [`Workspace: ${event.workspaceId}`] : []),
    ...(event.amount !== undefined
      ? [`Amount: ${operationsAmount(event.amount, event.currency)}`]
      : []),
    ...(event.count !== undefined ? [`Count: ${event.count}`] : []),
  ].join('\n')
  const request =
    channel === 'webhook'
      ? webhookRequest(channels, event, text)
      : {
          url:
            channel === 'telegram'
              ? `https://api.telegram.org/bot${channels.telegramBotToken}/sendMessage`
              : `${channels.discordWebhookUrl}?wait=true`,
          headers: { 'content-type': 'application/json' },
          body:
            channel === 'telegram'
              ? { chat_id: channels.telegramChatId, text }
              : { content: text, allowed_mentions: { parse: [] } },
        }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let rejected: number | undefined
  try {
    const response = await fetch(request.url, {
      method: 'POST',
      // workerd 不支持 redirect: 'error'；manual 下 3xx 由 !response.ok 视为失败。
      redirect: 'manual',
      signal: controller.signal,
      headers: request.headers,
      body: JSON.stringify(request.body),
    })
    // 4xx（408、429 除外）是渠道配置错误（凭据、地址），重试不会变好：标记为不可重试，
    // 事件队列直接进死信，死信消费者也不再对同一坏渠道反复重投（events-dead-letter.ts）。
    if (response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status))
      rejected = response.status
    if (!response.ok) throw new Error('HTTP failure')
    if (channel === 'telegram' && !((await response.json()) as { ok?: boolean }).ok)
      throw new Error('API failure')
  } catch {
    if (rejected !== undefined) {
      log.error('operations.channel_rejected', { channel, status: rejected })
      throw new AppError(
        `OPERATIONS_${channel.toUpperCase()}_REJECTED`,
        `Operations ${channel} rejected the request; check the channel configuration`,
        { status: 422 },
      )
    }
    throw new AppError(
      `OPERATIONS_${channel.toUpperCase()}_DELIVERY_FAILED`,
      `Operations ${channel} delivery failed`,
      { status: 503 },
    )
  } finally {
    clearTimeout(timer)
  }
}

/** 渠道配置错误（4xx，408、429 除外）：重试无意义 */
export function isOperationsChannelRejected(error: unknown): boolean {
  return isAppError(error) && /^OPERATIONS_[A-Z]+_REJECTED$/.test(error.code)
}

/** 各渠道分别记录成功，重试只重发尚未成功的渠道；终态失败进入持久死信；告警本身的失败由死信消费者独立重试。 */
/** 投递领取的租约：领取者在此期间发送，超时未完成（崩溃等）则可被重新领取 */
export const OPERATIONS_DELIVERY_LEASE_SECONDS = 60

/**
 * 逐渠道投递。每个渠道先用单条语句领取 `<channel>:<event>:<sourceId>`（operations_delivery），
 * 在事务外调用渠道，成功后标记 sent 并写审计 `operations.sent.<channel>`；失败则释放租约并抛错，由队列重试。
 * 已 sent 的跳过；另一条重复消息正持有租约时抛可重试错误，稍后再看。
 * 渠道成功但标记失败时会重发一次：通用 webhook 带确定的 Idempotency-Key（`<event>:<sourceId>`）供接收端去重，
 * Telegram / Discord 不支持去重，这种情况下可能收到两条。
 */
export async function deliverOperations(db: Database, event: OperationsEvent) {
  const channels = await readOperationsChannels(db)
  for (const channel of ['telegram', 'discord', 'webhook'] as const) {
    if (!configured(channel, channels)) continue
    const key = `${channel}:${event.event}:${event.sourceId}`
    const [claimed] = await db
      .insert(operationsDelivery)
      .values({
        key,
        status: 'sending',
        claimedUntil: sql`now() + make_interval(secs => ${OPERATIONS_DELIVERY_LEASE_SECONDS})`,
      })
      .onConflictDoUpdate({
        target: operationsDelivery.key,
        set: {
          claimedUntil: sql`now() + make_interval(secs => ${OPERATIONS_DELIVERY_LEASE_SECONDS})`,
          attempts: sql`${operationsDelivery.attempts} + 1`,
        },
        setWhere: sql`${operationsDelivery.status} = 'sending' and ${operationsDelivery.claimedUntil} < now()`,
      })
      .returning({ key: operationsDelivery.key })
    if (!claimed) {
      const [current] = await db
        .select({ status: operationsDelivery.status })
        .from(operationsDelivery)
        .where(eq(operationsDelivery.key, key))
      if (current?.status === 'sent') continue
      throw new AppError('OPERATIONS_DELIVERY_IN_FLIGHT', 'Operations delivery in flight', {
        status: 503,
      })
    }
    try {
      await sendOperationsChannel(channel, channels, event)
    } catch (error) {
      await db
        .update(operationsDelivery)
        .set({ claimedUntil: sql`now()` })
        .where(and(eq(operationsDelivery.key, key), eq(operationsDelivery.status, 'sending')))
        .catch(() => undefined)
      throw error
    }
    await db
      .update(operationsDelivery)
      .set({ status: 'sent', sentAt: sql`now()` })
      .where(eq(operationsDelivery.key, key))
    await db.insert(auditLog).values({
      action: `operations.sent.${channel}`,
      targetType: 'operations_event',
      targetId: `${event.event}:${event.sourceId}`,
      ...(event.workspaceId ? { workspaceId: event.workspaceId } : {}),
    })
  }
}
