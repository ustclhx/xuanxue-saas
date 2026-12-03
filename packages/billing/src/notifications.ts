import type { SiteId } from '@xuanxue/config'
import {
  auditLog,
  bulkJobFloorSql,
  type Database,
  payment,
  probeBulkJob,
  refundRequest,
  user,
} from '@xuanxue/db'
import { type EmailQueueMessage, parseEmailQueueMessage } from '@xuanxue/email/queue'
import type { QueueProducer } from '@xuanxue/platform'
import { BULK_JOB_TIME_FLOOR, type BulkJobOutcome, bulkJobOutcome } from '@xuanxue/shared/bulk-job'
import { withRequestId } from '@xuanxue/shared/log'
import { and, asc, eq, gte, isNotNull, lte, ne, notExists, type SQL, sql } from 'drizzle-orm'
import { formatMoney } from './currency.ts'
import type { RefundNotification } from './refunds.ts'

export interface RefundMailOptions {
  db: Database
  queue: Pick<QueueProducer<EmailQueueMessage>, 'send'>
  /** 按用户归属站点与语言取品牌名 */
  appName: (locale: string | null, site: SiteId) => string
  /** 按用户归属站点取联系邮箱 */
  supportEmail: (locale: string | null, site: SiteId) => string
}
const action = (status: string) => `billing.refund_email.${status}.queued`

/** Reviewed requests themselves are durable pending work; markers are written after queue acceptance. */
export async function notifyRefundRequest(
  options: RefundMailOptions,
  notification: RefundNotification,
) {
  const { request } = notification
  if (request.status === 'pending' || !request.contactEmail) return
  const [sent] = await options.db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(and(eq(auditLog.targetId, request.id), eq(auditLog.action, action(request.status))))
  if (sent) return
  const [applicant] = await options.db
    .select({ locale: user.locale, site: user.site })
    .from(user)
    .where(eq(user.id, request.userId))
  if (!applicant) throw new Error('Refund applicant missing')
  // 退款金额是原订单币种的最小单位（JPY/KRW 无小数、TWD 按 Stripe 记两位），按订单币种格式化
  const [paid] = await options.db
    .select({ currency: payment.currency })
    .from(payment)
    .where(eq(payment.id, request.paymentId))
  if (!paid) throw new Error('Refund payment missing')
  const message = parseEmailQueueMessage({
    v: 1,
    site: applicant.site,
    template: 'refund-update',
    to: request.contactEmail,
    locale: applicant.locale,
    appName: options.appName(applicant.locale, applicant.site),
    idempotencyKey: `refund-notification:${request.id}:${request.status}`,
    props: {
      status: request.status,
      amount:
        request.approvedAmount === null
          ? null
          : formatMoney(request.approvedAmount, paid.currency, applicant.locale ?? 'en'),
      note: request.reviewNote ?? '',
      supportEmail: options.supportEmail(applicant.locale, applicant.site),
    },
  })
  if (!message) throw new Error('Invalid refund notification')
  await options.queue.send(withRequestId(message))
  await options.db.insert(auditLog).values({
    workspaceId: request.workspaceId,
    action: action(request.status),
    targetType: 'refund_request',
    targetId: request.id,
  })
}

/** 每轮最多补发的退款邮件数（add-ops-safeguards 登记的上限） */
export const REFUND_NOTIFICATION_LIMIT = 100

/**
 * Recover crashes between the saved review/settlement and notification; never move money.
 * 批量补发（定时任务）只发送 updated_at 在时间下限与数据库当前时间之间的申请，区间外的保留并告警；
 * 指定申请 ID 的即时发送不做探测，避免请求路径多一次往返。
 */
export async function flushRefundNotifications(
  options: RefundMailOptions,
  input: { requestId?: string } = {},
): Promise<{ queued: number; failures: string[]; guard?: BulkJobOutcome }> {
  const unsent = and(
    ne(refundRequest.status, 'pending'),
    input.requestId ? eq(refundRequest.id, input.requestId) : undefined,
    isNotNull(refundRequest.contactEmail),
    notExists(
      options.db
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.targetId, sql`${refundRequest.id}::text`),
            eq(
              auditLog.action,
              sql`'billing.refund_email.' || ${refundRequest.status} || '.queued'`,
            ),
          ),
        ),
    ),
  ) as SQL
  const batch = !input.requestId
  const outOfRange = batch
    ? (
        await probeBulkJob(
          options.db,
          sql`select count(*) from ${refundRequest} where ${unsent} and (${refundRequest.updatedAt}<${bulkJobFloorSql} or ${refundRequest.updatedAt}>now())`,
        )
      ).outOfRange
    : 0
  const rows = await options.db
    .select()
    .from(refundRequest)
    .where(
      batch
        ? and(
            unsent,
            gte(refundRequest.updatedAt, BULK_JOB_TIME_FLOOR),
            lte(refundRequest.updatedAt, sql`now()`),
          )
        : unsent,
    )
    .orderBy(asc(refundRequest.updatedAt), asc(refundRequest.id))
    .limit(REFUND_NOTIFICATION_LIMIT)
  let queued = 0
  const failures: string[] = []
  for (const request of rows) {
    try {
      await notifyRefundRequest(options, {
        request,
        contactEmail: request.contactEmail as string,
        idempotencyKey: `refund-notification:${request.id}:${request.status}`,
      })
      queued++
    } catch {
      failures.push(request.id)
      await options.db.insert(auditLog).values({
        workspaceId: request.workspaceId,
        action: 'billing.refund_email.failed',
        targetType: 'refund_request',
        targetId: request.id,
      })
    }
  }
  return {
    queued,
    failures,
    ...(batch && {
      guard: bulkJobOutcome({ processed: rows.length, cap: REFUND_NOTIFICATION_LIMIT, outOfRange }),
    }),
  }
}

/**
 * 旧格式退款邮件（整数最小单位 + 写死的 USD 标签）的金额：按退款通知键 `refund-notification:<申请 ID>:<状态>`
 * 查原订单币种，用与新消息相同的 formatMoney 换算。找不到申请或订单时返回 null（由调用方决定回退）。
 * 只读，不改退款金额与流程。
 */
export async function legacyRefundAmountText(
  db: Database,
  input: { idempotencyKey: string; amountMinor: number; locale: string | null | undefined },
): Promise<string | null> {
  const requestId = /^refund-notification:([0-9a-f-]{36}):/.exec(input.idempotencyKey)?.[1]
  if (!requestId) return null
  const [row] = await db
    .select({ currency: payment.currency })
    .from(refundRequest)
    .innerJoin(payment, eq(payment.id, refundRequest.paymentId))
    .where(eq(refundRequest.id, requestId))
  return row ? formatMoney(input.amountMinor, row.currency, input.locale ?? 'en') : null
}
