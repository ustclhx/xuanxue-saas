import { auditLog, type Database, organization, purchase } from '@xuanxue/db'
import { and, asc, eq, gte, inArray, lte, or, sql } from 'drizzle-orm'
import { billingErrorMessage } from './errors.ts'
import type { PaymentProvider } from './provider.ts'

/**
 * 只读发现「PayPal 已扣款而本地未入账」并告警（change add-paypal-payment-alerts）。
 *
 * 与补扣款任务（runPendingCaptures）完全分开：不改任何订单状态与 updated_at，不入账、不发起扣款，
 * 不改补扣款的候选、名额与顺序。对 PayPal 只做订单查询（getOrder），本任务给它加 15 秒截止，
 * 截止在本任务内实现，不改共用的请求与取令牌代码。
 * 每笔订单只告警一次：入队成功后写审计 `billing.paypal.unrecorded_alerted`，之后不再查询它。
 */

/** 本地仍待付款的订单至少创建这么久才检查（补扣款任务的最早检查时间是 10 分钟） */
export const UNRECORDED_SCAN_MIN_AGE_MS = 20 * 60_000
/** PayPal 扣款满这么久本地仍未入账才告警：正常付款的回调通常几分钟内入账 */
export const UNRECORDED_SCAN_GRACE_MS = 10 * 60_000
/** 本地刚被判失败的订单（例如超过 72 小时被批量判失败）在这段时间内再查一次 */
export const UNRECORDED_SCAN_FAILED_WINDOW_MS = 60 * 60_000
/** 本任务对单次订单查询的截止时间 */
export const UNRECORDED_SCAN_TIMEOUT_MS = 15_000
/** 每轮最多检查的订单数 */
export const UNRECORDED_SCAN_LIMIT = 50
/** 已告警的标记（审计）；targetId 为购买 ID */
export const UNRECORDED_ALERTED_ACTION = 'billing.paypal.unrecorded_alerted'

/** PayPal 扣款状态中表示钱已在商户账上的几种（部分退款也算：本地仍应有一笔付款记录） */
const PAID_CAPTURE = new Set(['COMPLETED', 'PARTIALLY_REFUNDED'])

/** 告警内容：不含个人信息，只有处理所需的站点、订单号末 6 位、金额币种、PayPal 状态与发现时间 */
export interface UnrecordedPaymentNotice {
  event: 'payment.unrecorded'
  /** 购买 ID（运营通知按「事件 + sourceId」去重） */
  sourceId: string
  workspaceId: string
  site: string
  /** PayPal 订单号末 6 位 */
  reference: string
  amount: number
  currency: string
  /** PayPal 一侧的扣款状态，如 COMPLETED */
  remoteStatus: string
  /** 发现时间（ISO 8601，UTC） */
  detectedAt: string
}

export interface UnrecordedScanResult {
  checked: number
  alerted: number
  failures: { targetId: string; error: string }[]
}

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('PayPal order lookup timed out')), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

/** 从订单原始数据取第一笔扣款（PayPal 一次性订单只有一笔）；读不出来时视为没有扣款 */
function firstCapture(raw: unknown): { status: string; createdAt: Date } | null {
  const units = (raw as { purchase_units?: unknown } | null)?.purchase_units
  if (!Array.isArray(units)) return null
  const captures = (units[0] as { payments?: { captures?: unknown } } | undefined)?.payments
    ?.captures
  const capture = Array.isArray(captures) ? (captures[0] as Record<string, unknown>) : undefined
  if (!capture || typeof capture.status !== 'string' || typeof capture.create_time !== 'string')
    return null
  const createdAt = new Date(capture.create_time)
  return Number.isFinite(createdAt.getTime()) ? { status: capture.status, createdAt } : null
}

export async function scanUnrecordedPayPalPayments(
  ctx: {
    db: Database
    providers: Partial<Record<string, PaymentProvider>>
    enabledProviders: readonly string[]
  },
  now = new Date(),
  options: {
    /** 运营告警入队，失败须抛错：不写已告警标记，下一轮重试 */
    notify?: (notice: UnrecordedPaymentNotice) => Promise<void>
    limit?: number
    /**
     * 仅供测试：只检查这些空间的订单（与 cron.ts 的 CronScope 相同约定，
     * scripts/check-cleanup-scope.mjs 检查）。生产调用不传。
     */
    workspaceIds?: readonly string[]
  } = {},
): Promise<UnrecordedScanResult> {
  const result: UnrecordedScanResult = { checked: 0, alerted: 0, failures: [] }
  const provider = ctx.providers.paypal
  if (!ctx.enabledProviders.includes('paypal') || provider?.id !== 'paypal' || !options.notify)
    return result
  const scope = options.workspaceIds
    ? options.workspaceIds.length
      ? inArray(purchase.workspaceId, [...options.workspaceIds])
      : sql`false`
    : undefined
  const alerted = ctx.db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.workspaceId, purchase.workspaceId),
        eq(auditLog.action, UNRECORDED_ALERTED_ACTION),
        sql`${auditLog.targetId} = ${purchase.id}::text`,
      ),
    )
  const rows = await ctx.db
    .select({ row: purchase, site: organization.site })
    .from(purchase)
    .innerJoin(organization, eq(organization.id, purchase.workspaceId))
    .where(
      and(
        eq(purchase.provider, 'paypal'),
        or(
          and(
            eq(purchase.status, 'pending'),
            lte(purchase.createdAt, new Date(now.getTime() - UNRECORDED_SCAN_MIN_AGE_MS)),
          ),
          and(
            eq(purchase.status, 'failed'),
            gte(purchase.updatedAt, new Date(now.getTime() - UNRECORDED_SCAN_FAILED_WINDOW_MS)),
          ),
        ),
        sql`not exists (${alerted})`,
        scope,
      ),
    )
    .orderBy(asc(purchase.createdAt), asc(purchase.id))
    .limit(options.limit ?? UNRECORDED_SCAN_LIMIT)
  for (const { row, site } of rows) {
    result.checked++
    try {
      const order = await withDeadline(
        provider.getOrder(row.providerOrderId),
        UNRECORDED_SCAN_TIMEOUT_MS,
      )
      const capture = firstCapture(order.raw)
      if (
        !capture ||
        !PAID_CAPTURE.has(capture.status) ||
        now.getTime() - capture.createdAt.getTime() < UNRECORDED_SCAN_GRACE_MS
      )
        continue
      // 查询期间回调可能已入账：发告警前再看一次本地状态
      const [current] = await ctx.db
        .select({ status: purchase.status })
        .from(purchase)
        .where(eq(purchase.id, row.id))
      if (current?.status !== 'pending' && current?.status !== 'failed') continue
      await options.notify({
        event: 'payment.unrecorded',
        sourceId: row.id,
        workspaceId: row.workspaceId,
        site,
        reference: row.providerOrderId.slice(-6),
        amount: row.amount,
        currency: row.currency,
        remoteStatus: capture.status,
        detectedAt: now.toISOString(),
      })
      await ctx.db.insert(auditLog).values({
        workspaceId: row.workspaceId,
        action: UNRECORDED_ALERTED_ACTION,
        targetType: 'purchase',
        targetId: row.id,
        meta: {
          providerOrderId: row.providerOrderId,
          localStatus: current.status,
          remoteStatus: capture.status,
          capturedAt: capture.createdAt.toISOString(),
          amount: row.amount,
          currency: row.currency,
        },
      })
      result.alerted++
    } catch (error) {
      // 查询失败或入队失败：什么也不写，下一轮再查
      result.failures.push({ targetId: row.id, error: billingErrorMessage(error) })
    }
  }
  return result
}
