import { auditLog, type Database, organization, plan, purchase } from '@xuanxue/db'
import { and, asc, eq, gte, inArray, lte, sql } from 'drizzle-orm'
import { billingErrorMessage } from './errors.ts'
import type { PaymentProvider } from './provider.ts'

/**
 * 每日只读发现「PayPal 已扣款而本地未入账」并告警（change add-paypal-payment-alerts）。
 *
 * jobs 用单独的每日触发调用，与补扣款任务完全分开：不改任何订单（状态与 updated_at 都不动），
 * 不入账、不发起扣款。对 PayPal 只做订单查询；调用方传入只读扫描专用的 provider
 * （独立的令牌缓存键、带截止的 fetch），共用的请求与取令牌代码不改。
 *
 * 每次运行把近 35 天本地未入账（待付款或已判失败）的 PayPal 订单逐个查一遍；PayPal 显示已扣款且过了
 * 宽限期的发告警。同一订单每个 UTC 日最多告警一次（入队成功后写审计 `billing.paypal.unrecorded_alerted`，
 * 当天再遇到就跳过）；仍未处理的订单第二天会再提醒。整轮有时间预算，用完的留到下一次运行。
 */

/** 检查范围：近 35 天创建的订单（PayPal 后台可重发最近 30 天的回调，多留几天） */
export const UNRECORDED_SCAN_WINDOW_MS = 35 * 86_400_000
/** 订单至少创建这么久才检查 */
export const UNRECORDED_SCAN_MIN_AGE_MS = 20 * 60_000
/** PayPal 扣款满这么久本地仍未入账才告警：正常付款的回调通常几分钟内入账 */
export const UNRECORDED_SCAN_GRACE_MS = 10 * 60_000
/** 整轮时间预算：到时不再开始新的查询（定时触发每次最长 15 分钟） */
export const UNRECORDED_SCAN_BUDGET_MS = 10 * 60_000
/** 单次订单查询的等待上限（真实中止由调用方的 fetch 实现，这里兜底停止等待） */
export const UNRECORDED_SCAN_TIMEOUT_MS = 15_000
/** 已告警记录；targetId 为购买 ID */
export const UNRECORDED_ALERTED_ACTION = 'billing.paypal.unrecorded_alerted'

/** PayPal 扣款状态中表示钱已在商户账上的几种（部分退款也算：本地仍应有一笔付款记录） */
const PAID_CAPTURE = new Set(['COMPLETED', 'PARTIALLY_REFUNDED'])

/** 告警内容：不含个人信息，只有处理所需的站点、订单号末 6 位、金额币种、PayPal 状态与发现时间 */
export interface UnrecordedPaymentNotice {
  event: 'payment.unrecorded'
  /** 本站购买 ID（后台「一次性购买」里的订单 ID） */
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
  /** 这笔订单的积分包：名称、应发积分数、积分有效天数（无期限时缺省）——人工补发时照此填写 */
  pack: string
  credits: number
  expiryDays?: number
}

export interface UnrecordedScanResult {
  checked: number
  alerted: number
  /** 时间预算用完、留到下一次运行的订单数 */
  deferred: number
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
    /** 运营告警入队，失败须抛错：不写已告警记录，下一次运行再试 */
    notify?: (notice: UnrecordedPaymentNotice) => Promise<void>
    /** 整轮时间预算（毫秒），测试可缩短 */
    budgetMs?: number
    /** 计时用的时钟，测试可替换 */
    clock?: () => number
    /**
     * 仅供测试：只检查这些空间的订单（与 cron.ts 的 CronScope 相同约定，
     * scripts/check-cleanup-scope.mjs 检查）。生产调用不传。
     */
    workspaceIds?: readonly string[]
  } = {},
): Promise<UnrecordedScanResult> {
  const result: UnrecordedScanResult = { checked: 0, alerted: 0, deferred: 0, failures: [] }
  const provider = ctx.providers.paypal
  const { notify } = options
  if (!ctx.enabledProviders.includes('paypal') || provider?.id !== 'paypal' || !notify)
    return result
  const clock = options.clock ?? Date.now
  const startedAt = clock()
  const budget = options.budgetMs ?? UNRECORDED_SCAN_BUDGET_MS
  /** 本轮的「此刻」：起点 now 加上已用时间 */
  const current = () => new Date(now.getTime() + (clock() - startedAt))
  const scope = options.workspaceIds
    ? options.workspaceIds.length
      ? inArray(purchase.workspaceId, [...options.workspaceIds])
      : sql`false`
    : undefined

  const candidates = await ctx.db
    .select({
      row: purchase,
      site: organization.site,
      pack: plan.key,
      credits: plan.credits,
      expiryDays: plan.creditExpiryDays,
    })
    .from(purchase)
    .innerJoin(organization, eq(organization.id, purchase.workspaceId))
    .innerJoin(plan, eq(plan.id, purchase.planId))
    .where(
      and(
        eq(purchase.provider, 'paypal'),
        inArray(purchase.status, ['pending', 'failed']),
        gte(purchase.createdAt, new Date(now.getTime() - UNRECORDED_SCAN_WINDOW_MS)),
        lte(purchase.createdAt, new Date(now.getTime() - UNRECORDED_SCAN_MIN_AGE_MS)),
        scope,
      ),
    )
    .orderBy(asc(purchase.createdAt), asc(purchase.id))
  if (!candidates.length) return result

  // 当天（UTC）已告警的订单跳过：一次按空间索引批量读取
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const alertedToday = new Set(
    (
      await ctx.db
        .select({ targetId: auditLog.targetId })
        .from(auditLog)
        .where(
          and(
            inArray(auditLog.workspaceId, [...new Set(candidates.map((c) => c.row.workspaceId))]),
            eq(auditLog.action, UNRECORDED_ALERTED_ACTION),
            inArray(
              auditLog.targetId,
              candidates.map((c) => c.row.id),
            ),
            gte(auditLog.createdAt, dayStart),
          ),
        )
    ).map((entry) => entry.targetId),
  )

  for (const { row, site, pack, credits, expiryDays } of candidates) {
    if (alertedToday.has(row.id)) continue
    if (clock() - startedAt >= budget) {
      result.deferred++
      continue
    }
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
        current().getTime() - capture.createdAt.getTime() < UNRECORDED_SCAN_GRACE_MS
      )
        continue
      // 查询期间回调可能已入账：发告警前再看一次本地状态
      const [local] = await ctx.db
        .select({ status: purchase.status })
        .from(purchase)
        .where(eq(purchase.id, row.id))
      if (local?.status !== 'pending' && local?.status !== 'failed') continue
      await notify({
        event: 'payment.unrecorded',
        sourceId: row.id,
        workspaceId: row.workspaceId,
        site,
        reference: row.providerOrderId.slice(-6),
        amount: row.amount,
        currency: row.currency,
        remoteStatus: capture.status,
        detectedAt: current().toISOString(),
        pack,
        credits,
        ...(expiryDays === null ? {} : { expiryDays }),
      })
      await ctx.db.insert(auditLog).values({
        workspaceId: row.workspaceId,
        action: UNRECORDED_ALERTED_ACTION,
        targetType: 'purchase',
        targetId: row.id,
        createdAt: now,
        meta: {
          providerOrderId: row.providerOrderId,
          localStatus: local.status,
          remoteStatus: capture.status,
          capturedAt: capture.createdAt.toISOString(),
          amount: row.amount,
          currency: row.currency,
          planPriceId: row.planPriceId,
        },
      })
      result.alerted++
    } catch (error) {
      // 查询失败或入队失败：不写已告警记录，下一次运行再试
      result.failures.push({ targetId: row.id, error: billingErrorMessage(error) })
    }
  }
  return result
}
