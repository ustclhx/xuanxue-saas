import { auditLog, type Database, organization, purchase } from '@xuanxue/db'
import { and, asc, eq, gte, inArray, lte, sql } from 'drizzle-orm'
import { billingErrorMessage } from './errors.ts'
import type { PaymentProvider } from './provider.ts'

/**
 * 只读发现「PayPal 已扣款而本地未入账」并告警（change add-paypal-payment-alerts）。
 *
 * 与补扣款任务（runPendingCaptures）完全分开：不改任何订单（状态与 updated_at 都不动），不入账、
 * 不发起扣款，不改补扣款的候选、名额与顺序。对 PayPal 只做订单查询；请求截止由调用方传入的专用
 * provider 实现（jobs 给它一个带截止的 fetch），不改共用的请求与取令牌代码。
 *
 * 每笔订单的进度记在审计表（按空间索引查询），不加列、不加表：
 * - found：发现已扣款未入账，记下告警内容（在按订单加锁的短事务里写，同一订单只写一次）
 * - sending：本次准备入队，带 10 分钟租约；租约内其他执行者不重复入队
 * - alerted：已交给运营通知队列（终态）
 * - skipped：入队前复查发现订单已在别处入账或退款，不再告警（终态）
 * - checked：已判失败的订单查过一次、PayPal 没有扣款（终态，之后不再查）
 * found 之后未到终态的，每轮都会重试入队（不受发现窗口限制），所以短暂故障不会漏报。
 * 入队至少一次：入队成功但写 alerted 失败时，租约过后会再入队一次，运营通知按「事件 + 订单」去重。
 */

/** 本地仍待付款的订单至少创建这么久才检查（补扣款任务的最早检查时间是 10 分钟） */
export const UNRECORDED_SCAN_MIN_AGE_MS = 20 * 60_000
/** PayPal 扣款满这么久本地仍未入账才告警：正常付款的回调通常几分钟内入账 */
export const UNRECORDED_SCAN_GRACE_MS = 10 * 60_000
/** 已判失败的订单在创建后这么久内会被检查一次（覆盖 72 小时批量判失败，并留出故障恢复时间） */
export const UNRECORDED_SCAN_FAILED_WINDOW_MS = 8 * 86_400_000
/** 已发现但未送出的告警的重试范围（PayPal 后台可重发最近 30 天的回调） */
export const UNRECORDED_NOTICE_WINDOW_MS = 30 * 86_400_000
/** 入队租约：租约内其他执行者不重复入队，过期后可重试 */
export const UNRECORDED_SEND_LEASE_MS = 10 * 60_000
/** 整轮时间预算：到时不再开始新的查询，剩余订单留到下一轮（远小于 10 分钟的调度间隔） */
export const UNRECORDED_SCAN_BUDGET_MS = 60_000
/** 单次订单查询的等待上限（真实中止由调用方的 fetch 实现，这里兜底停止等待） */
export const UNRECORDED_SCAN_TIMEOUT_MS = 15_000
/** 每轮最多查询的订单数 */
export const UNRECORDED_SCAN_LIMIT = 50

export const UNRECORDED_FOUND_ACTION = 'billing.paypal.unrecorded_found'
export const UNRECORDED_SENDING_ACTION = 'billing.paypal.unrecorded_sending'
export const UNRECORDED_ALERTED_ACTION = 'billing.paypal.unrecorded_alerted'
export const UNRECORDED_SKIPPED_ACTION = 'billing.paypal.unrecorded_skipped'
export const UNRECORDED_CHECKED_ACTION = 'billing.paypal.unrecorded_checked'
const STATE_ACTIONS = [
  UNRECORDED_FOUND_ACTION,
  UNRECORDED_SENDING_ACTION,
  UNRECORDED_ALERTED_ACTION,
  UNRECORDED_SKIPPED_ACTION,
  UNRECORDED_CHECKED_ACTION,
]

/** PayPal 扣款状态中表示钱已在商户账上的几种（部分退款也算：本地仍应有一笔付款记录） */
const PAID_CAPTURE = new Set(['COMPLETED', 'PARTIALLY_REFUNDED'])
/** 已判失败的订单遇到这些状态时还不能下结论，之后再查 */
const UNSETTLED_CAPTURE = new Set(['PENDING'])

/** 告警内容：不含个人信息，只有处理所需的站点、订单号末 6 位、金额币种、PayPal 状态与发现时间 */
export interface UnrecordedPaymentNotice {
  event: 'payment.unrecorded'
  /** 本站购买 ID（运营通知按「事件 + sourceId」去重；后台「一次性购买」里的订单 ID） */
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
  found: number
  alerted: number
  /** 时间预算用完、留到下一轮的订单数 */
  deferred: number
  failures: { targetId: string; error: string }[]
}

type Candidate = {
  row: typeof purchase.$inferSelect
  site: string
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

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0]
/** 同一订单的状态变更串行进行（事务级咨询锁，事务结束释放） */
async function lockOrder(tx: Tx, purchaseId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`paypal-unrecorded:${purchaseId}`}, 0))`,
  )
}
async function states(tx: Tx | Database, workspaceId: string, purchaseId: string) {
  const rows = await tx
    .select({ action: auditLog.action, createdAt: auditLog.createdAt, meta: auditLog.meta })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.workspaceId, workspaceId),
        inArray(auditLog.action, STATE_ACTIONS),
        eq(auditLog.targetId, purchaseId),
      ),
    )
  return rows
}

export async function scanUnrecordedPayPalPayments(
  ctx: {
    db: Database
    providers: Partial<Record<string, PaymentProvider>>
    enabledProviders: readonly string[]
  },
  now = new Date(),
  options: {
    /** 运营告警入队，失败须抛错：租约过后重试 */
    notify?: (notice: UnrecordedPaymentNotice) => Promise<void>
    limit?: number
    /** 整轮时间预算（毫秒），测试可缩短 */
    budgetMs?: number
    /** 当前时刻（用于预算与发现时间），测试可替换 */
    clock?: () => number
    /**
     * 仅供测试：只检查这些空间的订单（与 cron.ts 的 CronScope 相同约定，
     * scripts/check-cleanup-scope.mjs 检查）。生产调用不传。
     */
    workspaceIds?: readonly string[]
  } = {},
): Promise<UnrecordedScanResult> {
  const result: UnrecordedScanResult = {
    checked: 0,
    found: 0,
    alerted: 0,
    deferred: 0,
    failures: [],
  }
  const provider = ctx.providers.paypal
  const { notify } = options
  if (!ctx.enabledProviders.includes('paypal') || provider?.id !== 'paypal' || !notify)
    return result
  const clock = options.clock ?? Date.now
  const startedAt = clock()
  const budget = options.budgetMs ?? UNRECORDED_SCAN_BUDGET_MS
  const outOfTime = () => clock() - startedAt >= budget
  /** 本轮的「此刻」：起点 now 加上已用时间（发现时间与扣款宽限都按它算） */
  const current = () => new Date(now.getTime() + (clock() - startedAt))
  const at = (ms: number) => new Date(now.getTime() - ms)
  const scope = options.workspaceIds
    ? options.workspaceIds.length
      ? inArray(purchase.workspaceId, [...options.workspaceIds])
      : sql`false`
    : undefined

  // 候选：发现窗口内仍待付款或已判失败的 PayPal 订单（只读）
  const candidates: Candidate[] = await ctx.db
    .select({ row: purchase, site: organization.site })
    .from(purchase)
    .innerJoin(organization, eq(organization.id, purchase.workspaceId))
    .where(
      and(
        eq(purchase.provider, 'paypal'),
        inArray(purchase.status, ['pending', 'failed']),
        gte(purchase.createdAt, at(UNRECORDED_NOTICE_WINDOW_MS)),
        lte(purchase.createdAt, at(UNRECORDED_SCAN_MIN_AGE_MS)),
        scope,
      ),
    )
    // 补扣款任务每轮刷新它查过的待付款订单的 updated_at：按它升序，各订单轮流被检查
    .orderBy(asc(purchase.updatedAt), asc(purchase.id))

  const deliver = async (candidate: Candidate) => {
    const { row } = candidate
    const notice = await ctx.db.transaction(async (tx) => {
      await lockOrder(tx, row.id)
      const marks = await states(tx, row.workspaceId, row.id)
      if (
        marks.some((s) => [UNRECORDED_ALERTED_ACTION, UNRECORDED_SKIPPED_ACTION].includes(s.action))
      )
        return null
      const found = marks.find((s) => s.action === UNRECORDED_FOUND_ACTION)
      if (!found) return null
      const leaseFrom = now.getTime() - UNRECORDED_SEND_LEASE_MS
      if (
        marks.some(
          (s) => s.action === UNRECORDED_SENDING_ACTION && s.createdAt.getTime() > leaseFrom,
        )
      )
        return null
      // 入队前复查：订单已在别处入账或退款时不再告警
      const [local] = await tx
        .select({ status: purchase.status })
        .from(purchase)
        .where(eq(purchase.id, row.id))
      if (local?.status !== 'pending' && local?.status !== 'failed') {
        await tx.insert(auditLog).values({
          workspaceId: row.workspaceId,
          action: UNRECORDED_SKIPPED_ACTION,
          targetType: 'purchase',
          targetId: row.id,
          meta: { localStatus: local?.status ?? null },
        })
        return null
      }
      await tx.insert(auditLog).values({
        workspaceId: row.workspaceId,
        action: UNRECORDED_SENDING_ACTION,
        targetType: 'purchase',
        targetId: row.id,
        createdAt: now,
      })
      return (found.meta as { notice: UnrecordedPaymentNotice }).notice
    })
    if (!notice) return
    // 事务外入队；失败时不写 alerted，租约过后下一轮重试
    await notify(notice)
    await ctx.db.insert(auditLog).values({
      workspaceId: row.workspaceId,
      action: UNRECORDED_ALERTED_ACTION,
      targetType: 'purchase',
      targetId: row.id,
    })
    result.alerted++
  }

  // 一次取回所有候选的进度记录（按空间索引）
  const progress = new Map<string, { action: string }[]>()
  if (candidates.length) {
    const rows = await ctx.db
      .select({ action: auditLog.action, targetId: auditLog.targetId })
      .from(auditLog)
      .where(
        and(
          inArray(auditLog.workspaceId, [...new Set(candidates.map((c) => c.row.workspaceId))]),
          inArray(auditLog.action, STATE_ACTIONS),
          inArray(
            auditLog.targetId,
            candidates.map((c) => c.row.id),
          ),
        ),
      )
    for (const entry of rows)
      if (entry.targetId)
        progress.set(entry.targetId, [...(progress.get(entry.targetId) ?? []), entry])
  }
  const toCheck: Candidate[] = []
  for (const candidate of candidates) {
    const { row } = candidate
    const marks = progress.get(row.id) ?? []
    const done = marks.some((s) =>
      [UNRECORDED_ALERTED_ACTION, UNRECORDED_SKIPPED_ACTION, UNRECORDED_CHECKED_ACTION].includes(
        s.action,
      ),
    )
    if (done) continue
    if (marks.some((s) => s.action === UNRECORDED_FOUND_ACTION)) {
      // 已发现、未送出：不受发现窗口限制，每轮重试（入队很快，不占查询预算）
      try {
        await deliver(candidate)
      } catch (error) {
        result.failures.push({ targetId: row.id, error: billingErrorMessage(error) })
      }
      continue
    }
    if (
      row.status === 'failed' &&
      row.createdAt.getTime() < now.getTime() - UNRECORDED_SCAN_FAILED_WINDOW_MS
    )
      continue
    toCheck.push(candidate)
  }

  // 查询顺序：先查已判失败的（每单查过即记 checked，队列会清空），再查待付款的。
  // 待付款的按轮次错开起点轮流检查（不写任何记录）：即使超过每轮名额，几轮内也都会查到。
  const failed = toCheck.filter((c) => c.row.status === 'failed')
  const pending = toCheck.filter((c) => c.row.status === 'pending')
  const round = Math.floor(now.getTime() / 600_000)
  const offset = pending.length
    ? (round * (options.limit ?? UNRECORDED_SCAN_LIMIT)) % pending.length
    : 0
  const ordered = [...failed, ...pending.slice(offset), ...pending.slice(0, offset)]
  for (const candidate of ordered) {
    if (result.checked >= (options.limit ?? UNRECORDED_SCAN_LIMIT) || outOfTime()) {
      result.deferred++
      continue
    }
    const { row, site } = candidate
    result.checked++
    try {
      const order = await withDeadline(
        provider.getOrder(row.providerOrderId),
        UNRECORDED_SCAN_TIMEOUT_MS,
      )
      const capture = firstCapture(order.raw)
      const paid =
        capture &&
        PAID_CAPTURE.has(capture.status) &&
        current().getTime() - capture.createdAt.getTime() >= UNRECORDED_SCAN_GRACE_MS
      if (!paid) {
        // 已判失败且 PayPal 明确没有成功扣款：记一次，之后不再查
        if (row.status === 'failed' && !(capture && UNSETTLED_CAPTURE.has(capture.status)))
          await ctx.db.transaction(async (tx) => {
            await lockOrder(tx, row.id)
            if ((await states(tx, row.workspaceId, row.id)).length) return
            await tx.insert(auditLog).values({
              workspaceId: row.workspaceId,
              action: UNRECORDED_CHECKED_ACTION,
              targetType: 'purchase',
              targetId: row.id,
              meta: { remoteStatus: capture?.status ?? order.remoteStatus ?? null },
            })
          })
        continue
      }
      const recorded = await ctx.db.transaction(async (tx) => {
        await lockOrder(tx, row.id)
        if ((await states(tx, row.workspaceId, row.id)).length) return false
        // 查询期间回调可能已入账：登记前再看一次本地状态
        const [local] = await tx
          .select({ status: purchase.status })
          .from(purchase)
          .where(eq(purchase.id, row.id))
        if (local?.status !== 'pending' && local?.status !== 'failed') return false
        const notice: UnrecordedPaymentNotice = {
          event: 'payment.unrecorded',
          sourceId: row.id,
          workspaceId: row.workspaceId,
          site,
          reference: row.providerOrderId.slice(-6),
          amount: row.amount,
          currency: row.currency,
          remoteStatus: capture.status,
          detectedAt: current().toISOString(),
        }
        await tx.insert(auditLog).values({
          workspaceId: row.workspaceId,
          action: UNRECORDED_FOUND_ACTION,
          targetType: 'purchase',
          targetId: row.id,
          meta: {
            notice,
            providerOrderId: row.providerOrderId,
            localStatus: local.status,
            capturedAt: capture.createdAt.toISOString(),
          },
        })
        return true
      })
      if (!recorded) continue
      result.found++
      await deliver(candidate)
    } catch (error) {
      // 查询失败或入队失败：未登记的下一轮再查，已登记的下一轮重试入队
      result.failures.push({ targetId: row.id, error: billingErrorMessage(error) })
    }
  }
  return result
}
