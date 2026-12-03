import {
  type CreditsTransaction,
  expireWorkspaceCredits,
  lockWorkspaceCredits,
  reconcileWorkspaceCredits,
} from '@xuanxue/credits'
import {
  auditLog,
  bulkJobFloorSql,
  type CreditHold,
  creditGrant,
  creditHold,
  type Database,
  operationsOutbox,
  organization,
  payment,
  plan,
  planPrice,
  probeBulkJob,
  purchase,
  refundRequest,
  subscription,
} from '@xuanxue/db'
import { AppError } from '@xuanxue/shared'
import {
  BULK_JOB_TIME_FLOOR,
  type BulkJobOutcome,
  bulkJobOutcome,
  bulkJobSkipped,
  checkBulkJobTime,
  cutoffBefore,
} from '@xuanxue/shared/bulk-job'
import {
  type AnyColumn,
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  min,
  or,
  sql,
} from 'drizzle-orm'
import { billingErrorMessage } from './errors.ts'
import {
  applyBillingEvent,
  type BillingProviders,
  grantSubscriptionMonth,
  lockWorkspaceBilling,
  prepareBillingEvents,
  subscriptionMonthAnchor,
} from './events.ts'
import { flushOperationsOutbox, stageOperationsNotice } from './operations-outbox.ts'
import { PayPalHttpError } from './paypal/transport.ts'
import type { NormalizedEvent, OrderSnapshot, PaymentSnapshot } from './provider.ts'
import { type BillingServiceContext, capturePurchase } from './services.ts'

export interface CronFailure {
  job: string
  workspaceId: string
  targetId: string
  error: string
}
export interface CronOptions {
  /** Called after a durable audit entry; callback failures propagate to the scheduler. */
  alert?: (failure: CronFailure) => void | Promise<void>
  /** 仅供测试缩小每轮上限；生产使用下方常量 */
  cap?: number
}
/**
 * 仅供测试的空间范围（runCreditExpiration、runSubscriptionReconciliation、clearResolvedRefundContacts；
 * 与 runHoldSweep 的同名选项一致）。并行运行的测试文件共用一个库，不限范围时会处理别的用例的行，
 * 或让本用例的行被更早到期的遗留行挤出本轮上限。生产调用（jobs 的 cron）不传，此时候选查询与
 * 未加此选项前逐字相同；区间外探测、时钟检查、上限与报告仍按全库计算。传入时只会少选：只给
 * 候选查询多加一个空间条件，空数组什么也不选。测试中的调用必须传入（scripts/check-cleanup-scope.mjs 检查）。
 * 测试传入的数组须为本用例的空间 id（非空）；传 undefined 等于不限范围、按全库处理，所以测试调用里
 * 不要让 workspaceIds 取自可能为 undefined 的变量。
 */
export interface CronScope {
  workspaceIds?: readonly string[]
}
/** drizzle 的 and() 忽略 undefined：不传 workspaceIds 时返回 undefined，候选查询文本与参数不变 */
function workspaceScope(column: AnyColumn, workspaceIds?: readonly string[]) {
  if (!workspaceIds) return undefined
  return workspaceIds.length ? inArray(column, [...workspaceIds]) : sql`false`
}
export interface CronResult {
  processed: number
  failures: CronFailure[]
  /** 删除 / 销毁 / 外部写任务的防护结果（add-ops-safeguards），由 jobs 记录日志并告警 */
  guard?: BulkJobOutcome
}

/** 每轮上限（add-ops-safeguards D2，使用者 2026-11-25 确认）；超出部分留到下一轮 */
export const CREDIT_EXPIRATION_CAP = 200
export const HOLD_SWEEP_CAP = 500
export const SUBSCRIPTION_CANCEL_CAP = 50
export const REFUND_CONTACT_CLEANUP_CAP = 500
/** 退款联系邮箱的保留期与最小保留期 */
export const REFUND_CONTACT_RETENTION_DAYS = 30
const REFUND_CONTACT_MIN_RETENTION_MS = 86_400_000
async function failed(
  db: Database,
  result: CronResult,
  options: CronOptions,
  job: string,
  workspaceId: string,
  targetId: string,
  error: unknown,
) {
  const failure = { job, workspaceId, targetId, error: billingErrorMessage(error) }
  result.failures.push(failure)
  await db.insert(auditLog).values({
    workspaceId,
    action: `billing.cron.${job}.failed`,
    targetId,
    meta: { error: failure.error },
  })
  await options.alert?.(failure)
}

/**
 * Expire even fully reserved grants; allocations settle through the credits API later.
 * 每轮最多 200 个空间，按最早到期批次排序；以数据库时钟为基准，到期时间早于下限的批次不处理并告警。
 */
export async function runCreditExpiration(
  db: Database,
  now = new Date(),
  // workspaceIds 见 CronScope：范围外空间的积分不过期
  options: CronOptions & CronScope = {},
): Promise<CronResult> {
  const { dbNow, outOfRange } = await probeBulkJob(
    db,
    sql`select count(*) from ${creditGrant} where ${creditGrant.status}='active' and ${creditGrant.expiresAt}<${bulkJobFloorSql}`,
  )
  const verdict = checkBulkJobTime({ appNow: now, dbNow })
  if (!verdict.ok) return { processed: 0, failures: [], guard: bulkJobSkipped(verdict.reason) }
  const workspaces = await db
    .select({ workspaceId: creditGrant.workspaceId })
    .from(creditGrant)
    .where(
      and(
        eq(creditGrant.status, 'active'),
        gte(creditGrant.expiresAt, BULK_JOB_TIME_FLOOR),
        lte(creditGrant.expiresAt, dbNow),
        workspaceScope(creditGrant.workspaceId, options.workspaceIds),
      ),
    )
    .groupBy(creditGrant.workspaceId)
    .orderBy(asc(min(creditGrant.expiresAt)), asc(creditGrant.workspaceId))
    .limit(options.cap ?? CREDIT_EXPIRATION_CAP)
  const result: CronResult = { processed: 0, failures: [] }
  for (const { workspaceId } of workspaces) {
    try {
      await db.transaction(async (tx) => {
        await lockWorkspaceBilling(tx, workspaceId)
        await expireWorkspaceCredits(db, workspaceId, tx, dbNow, BULK_JOB_TIME_FLOOR)
      })
      result.processed++
    } catch (error) {
      await failed(db, result, options, 'expiration', workspaceId, workspaceId, error)
    }
  }
  result.guard = bulkJobOutcome({
    processed: workspaces.length,
    cap: options.cap ?? CREDIT_EXPIRATION_CAP,
    outOfRange,
  })
  return result
}

/**
 * Historical payment periods and prices determine month 0..11, including inactive prices.
 * Late months retain retrospective expiry and expire in the same transaction: no
 * spendable resurrection. Only source claims persist; no in-memory execution history.
 */
export async function runAnnualGrants(
  db: Database,
  now = new Date(),
  options: CronOptions & { subscriptionCreditGraceHours?: number } = {},
): Promise<CronResult> {
  const workspaces = await db
    .selectDistinct({ workspaceId: payment.workspaceId })
    .from(payment)
    .innerJoin(planPrice, eq(planPrice.id, payment.planPriceId))
    .where(
      and(
        // 部分退款的年付继续按未退款份额发放后续月份；全额退款与争议停止发放。
        inArray(payment.status, ['succeeded', 'partially_refunded']),
        lt(payment.refundedAmount, payment.amount),
        inArray(payment.kind, ['initial', 'renewal']),
        eq(planPrice.interval, 'year'),
        lte(payment.periodStart, now),
      ),
    )
  const result: CronResult = { processed: 0, failures: [] }
  for (const { workspaceId } of workspaces) {
    try {
      const count = await db.transaction(async (tx) => {
        await lockWorkspaceBilling(tx, workspaceId)
        const rows = await tx
          .select({ paid: payment, price: planPrice, selectedPlan: plan })
          .from(payment)
          .innerJoin(planPrice, eq(planPrice.id, payment.planPriceId))
          .innerJoin(plan, eq(plan.id, planPrice.planId))
          .innerJoin(subscription, eq(subscription.id, payment.subscriptionId))
          .innerJoin(organization, eq(organization.id, payment.workspaceId))
          .where(
            and(
              eq(payment.workspaceId, workspaceId),
              eq(subscription.workspaceId, workspaceId),
              isNull(organization.deletedAt),
              inArray(payment.status, ['succeeded', 'partially_refunded']),
              lt(payment.refundedAmount, payment.amount),
              inArray(payment.kind, ['initial', 'renewal']),
              eq(planPrice.interval, 'year'),
              or(
                inArray(subscription.status, ['active', 'trialing']),
                and(
                  eq(subscription.status, 'canceled'),
                  eq(subscription.cancelAtPeriodEnd, true),
                  lt(sql`${now.toISOString()}::timestamptz`, subscription.currentPeriodEnd),
                ),
              ),
            ),
          )
        let granted = 0
        for (const { paid, price, selectedPlan } of rows) {
          if (!paid.periodStart || !paid.periodEnd) throw new Error('Missing annual paid period')
          for (let month = 0; month < 12; month++) {
            const start = subscriptionMonthAnchor(paid.periodStart, month)
            if (start > now || start >= paid.periodEnd) break
            // Source identity is global, including revoked/expired grants and other workspaces.
            const [claimed] = await tx
              .select({ id: creditGrant.id })
              .from(creditGrant)
              .where(
                and(
                  eq(creditGrant.source, 'subscription'),
                  eq(creditGrant.sourceRef, `${paid.id}:${month}`),
                ),
              )
            if (claimed) continue
            const created = await grantSubscriptionMonth(
              tx,
              paid,
              price,
              selectedPlan,
              month,
              now,
              options.subscriptionCreditGraceHours ?? 24,
            )
            if (created) granted++
          }
        }
        await expireWorkspaceCredits(db, workspaceId, tx, now)
        return granted
      })
      result.processed += count
    } catch (error) {
      await failed(db, result, options, 'annual_grants', workspaceId, workspaceId, error)
    }
  }
  return result
}

export type HoldSweepHandler = (context: {
  db: Database
  /** DB-only handler: pass this transaction to credits.capture/release; no network I/O. */
  tx: CreditsTransaction
  hold: CreditHold
  now: Date
}) => Promise<void>
// Module-startup business handlers only; the finite refType set bounds this registry.
const holdSweepers = new Map<CreditHold['refType'], HoldSweepHandler>()
export function registerHoldSweeper(refType: CreditHold['refType'], handler: HoldSweepHandler) {
  if (holdSweepers.has(refType)) throw new Error(`Hold sweeper already registered: ${refType}`)
  holdSweepers.set(refType, handler)
  return () => {
    if (holdSweepers.get(refType) === handler) holdSweepers.delete(refType)
  }
}

/**
 * DB-only business handlers own settlement; no AI-specific policies are installed here.
 * 每轮最多 500 条，按 expires_at 升序；以数据库时钟为基准，到期时间早于下限的预扣不结算并告警。
 */
export async function runHoldSweep(
  db: Database,
  now = new Date(),
  options: CronOptions & {
    /**
     * 仅供测试：把候选预扣收窄到给定空间。并行运行的测试文件共用一个库，不限范围时会结算别的
     * 用例的到期预扣，或让本用例的预扣被更早到期的遗留预扣挤出本轮上限。生产调用（jobs 的 cron）
     * 不传，此时候选查询与未加此选项前逐字相同；区间外探测、时钟检查、上限与报告仍按全库计算。
     * 传入时只会少选、不会多释放：只有范围内空间的预扣会交给结算处理器。
     * 测试中的调用必须传入（scripts/check-cleanup-scope.mjs 检查）。
     */
    workspaceIds?: readonly string[]
  } = {},
): Promise<CronResult> {
  const { dbNow, outOfRange } = await probeBulkJob(
    db,
    sql`select count(*) from ${creditHold} where ${creditHold.status}='held' and ${creditHold.expiresAt}<${bulkJobFloorSql}`,
  )
  const verdict = checkBulkJobTime({ appNow: now, dbNow })
  if (!verdict.ok) return { processed: 0, failures: [], guard: bulkJobSkipped(verdict.reason) }
  const inRange = and(
    gte(creditHold.expiresAt, BULK_JOB_TIME_FLOOR),
    lte(creditHold.expiresAt, dbNow),
  )
  // drizzle 的 and() 忽略 undefined：不传 workspaceIds 时候选查询文本与参数不变
  const { workspaceIds } = options
  const scope = workspaceIds
    ? workspaceIds.length
      ? inArray(creditHold.workspaceId, [...workspaceIds])
      : sql`false`
    : undefined
  const holds = await db
    .select()
    .from(creditHold)
    .where(and(eq(creditHold.status, 'held'), inRange, scope))
    .orderBy(asc(creditHold.expiresAt), asc(creditHold.id))
    .limit(options.cap ?? HOLD_SWEEP_CAP)
  const result: CronResult = { processed: 0, failures: [] }
  for (const candidate of holds) {
    try {
      const handled = await db.transaction(async (tx) => {
        await lockWorkspaceBilling(tx, candidate.workspaceId)
        await lockWorkspaceCredits(tx, candidate.workspaceId)
        const [active] = await tx
          .select()
          .from(creditHold)
          .where(
            and(
              eq(creditHold.id, candidate.id),
              eq(creditHold.workspaceId, candidate.workspaceId),
              eq(creditHold.status, 'held'),
              inRange,
            ),
          )
        if (!active) return false
        const handler = holdSweepers.get(active.refType)
        if (!handler) throw new Error(`No hold sweeper registered: ${active.refType}`)
        await handler({ db, tx, hold: active, now: dbNow })
        return true
      })
      if (handled) result.processed++
    } catch (error) {
      await failed(db, result, options, 'hold_sweep', candidate.workspaceId, candidate.id, error)
    }
  }
  result.guard = bulkJobOutcome({
    processed: holds.length,
    cap: options.cap ?? HOLD_SWEEP_CAP,
    outOfRange,
  })
  return result
}

/**
 * Fetch remote state outside transactions; normalization cannot synthesize payments.
 * 只读同步不受限；PayPal 到期取消（外部写）每轮最多 50 次，按 current_period_end 升序。
 * 时钟偏差超过 5 分钟时本轮只同步不取消；到期时间早于下限的订阅不取消并告警。
 */
export async function runSubscriptionReconciliation(
  db: Database,
  providers: BillingProviders,
  // workspaceIds 见 CronScope：范围外的订阅不读取远端、不同步、不取消
  options: CronOptions & CronScope & { now?: () => Date } = {},
): Promise<CronResult> {
  const clock = options.now ?? (() => new Date())
  const elapsedCancel = and(
    eq(subscription.provider, 'paypal'),
    eq(subscription.cancelAtPeriodEnd, true),
  )
  const { dbNow, outOfRange } = await probeBulkJob(
    db,
    sql`select count(*) from ${subscription} where ${elapsedCancel} and ${subscription.currentPeriodEnd}<${bulkJobFloorSql}`,
  )
  const verdict = checkBulkJobTime({ appNow: clock(), dbNow })
  const rows = await db
    .select()
    .from(subscription)
    .where(
      and(
        or(
          inArray(subscription.status, ['active', 'trialing', 'past_due', 'paused']),
          and(eq(subscription.status, 'canceled'), eq(subscription.cancelAtPeriodEnd, true)),
        ),
        workspaceScope(subscription.workspaceId, options.workspaceIds),
      ),
    )
    .orderBy(sql`${subscription.currentPeriodEnd} asc nulls last`, asc(subscription.id))
  const result: CronResult = { processed: 0, failures: [] }
  let cancels = 0
  let capReached = false
  for (const row of rows) {
    try {
      const provider = providers[row.provider]
      if (!provider || provider.id !== row.provider)
        throw new Error('Missing or wrong billing provider')
      const [current] = await db.select().from(subscription).where(eq(subscription.id, row.id))
      if (!current) continue
      const fetchSnapshot = async () => {
        const remote = await provider.getSubscription(current.providerSubscriptionId)
        if (remote.providerSubscriptionId !== current.providerSubscriptionId)
          throw new Error('Remote billing object mismatch')
        return remote
      }
      let snapshot = await fetchSnapshot()
      // PayPal 终止后本地仍保留 cancelAtPeriodEnd=true，行会被再次选中；
      // 先读远端状态，已终止（CANCELLED/EXPIRED）时不再 cancel，保证幂等
      if (
        verdict.ok &&
        current.provider === 'paypal' &&
        current.cancelAtPeriodEnd &&
        current.currentPeriodEnd &&
        current.currentPeriodEnd.getTime() >= BULK_JOB_TIME_FLOOR.getTime() &&
        current.currentPeriodEnd <= dbNow &&
        snapshot.status !== 'canceled' &&
        snapshot.status !== 'expired'
      ) {
        if (cancels >= (options.cap ?? SUBSCRIPTION_CANCEL_CAP)) {
          // 超出上限的取消留到下一轮；本轮仍按远端快照同步本地状态
          capReached = true
        } else {
          cancels++
          await provider.cancelSubscription(current.providerSubscriptionId, { atPeriodEnd: false })
          snapshot = await fetchSnapshot()
        }
      }
      const now = clock()
      const event: NormalizedEvent = {
        provider: current.provider,
        type: 'subscription.updated',
        subscription: { ...snapshot, metadata: null },
        occurredAt: now,
        raw: snapshot.raw,
      }
      const prepared = await prepareBillingEvents([event], db, providers)
      await db.transaction((tx) => applyBillingEvent(tx, event, prepared, { now: () => now }))
      result.processed++
    } catch (error) {
      await failed(
        db,
        result,
        options,
        'subscription_reconciliation',
        row.workspaceId,
        row.id,
        error,
      )
    }
  }
  result.guard = bulkJobOutcome({
    processed: cancels,
    cap: options.cap ?? SUBSCRIPTION_CANCEL_CAP,
    capReached,
    tripped: verdict.ok ? [] : [{ reason: verdict.reason }],
    outOfRange,
  })
  return result
}

export async function runCreditReconciliation(
  db: Database,
  options: CronOptions = {},
): Promise<CronResult> {
  const workspaces = await db.select({ workspaceId: organization.id }).from(organization)
  const result: CronResult = { processed: 0, failures: [] }
  for (const { workspaceId } of workspaces) {
    try {
      const snapshot = await db.transaction(async (tx) => {
        await lockWorkspaceBilling(tx, workspaceId)
        return reconcileWorkspaceCredits(db, workspaceId, tx)
      })
      if (!snapshot.consistent)
        throw new Error(`Credit invariant difference: ${snapshot.difference}`)
      result.processed++
    } catch (error) {
      await failed(db, result, options, 'credit_reconciliation', workspaceId, workspaceId, error)
    }
  }
  return result
}

/**
 * Approval is not resolution: refunded uses updatedAt (completion), rejected uses review time.
 * 每轮最多 500 条，按完成时间升序；截止时间以数据库时钟为准，完成时间早于下限的行不清空并告警。
 */
export async function clearResolvedRefundContacts(
  db: Database,
  now = new Date(),
  {
    retentionDays = REFUND_CONTACT_RETENTION_DAYS,
    cap = REFUND_CONTACT_CLEANUP_CAP,
    // 见 CronScope：范围外空间的联系方式不清理
    workspaceIds,
  }: { retentionDays?: number; cap?: number } & CronScope = {},
) {
  const resolvedAt = sql`case when ${refundRequest.status}='rejected'
    then coalesce(${refundRequest.reviewedAt}, ${refundRequest.updatedAt}) else ${refundRequest.updatedAt} end`
  const resolved = and(
    isNotNull(refundRequest.contactEmail),
    inArray(refundRequest.status, ['rejected', 'refunded']),
  )
  const { dbNow, outOfRange } = await probeBulkJob(
    db,
    sql`select count(*) from ${refundRequest} where ${resolved} and ${resolvedAt}<${bulkJobFloorSql}`,
  )
  const cutoff = cutoffBefore(dbNow, retentionDays * 86_400_000)
  const verdict = checkBulkJobTime({
    appNow: now,
    dbNow,
    cutoffs: [{ at: cutoff, minRetentionMs: REFUND_CONTACT_MIN_RETENTION_MS }],
  })
  if (!verdict.ok) return { cleared: 0, guard: bulkJobSkipped(verdict.reason) }
  const candidates = db
    .select({ id: refundRequest.id })
    .from(refundRequest)
    .where(
      and(
        resolved,
        sql`${resolvedAt} >= ${bulkJobFloorSql}`,
        sql`${resolvedAt} < ${cutoff.toISOString()}::timestamptz`,
        workspaceScope(refundRequest.workspaceId, workspaceIds),
      ),
    )
    .orderBy(asc(resolvedAt), asc(refundRequest.id))
    .limit(cap)
  const cleared = await db
    .update(refundRequest)
    .set({ contactEmail: null })
    .where(and(inArray(refundRequest.id, candidates), isNotNull(refundRequest.contactEmail)))
    .returning({ id: refundRequest.id })
  return {
    cleared: cleared.length,
    guard: bulkJobOutcome({
      processed: cleared.length,
      cap,
      outOfRange,
    }),
  }
}

/** 补 capture 的时间阈值（design D4），Sandbox 验收确认订单实际过期行为后在此调整 */
export const PENDING_CAPTURE_MIN_AGE_MS = 10 * 60_000
export const PENDING_CAPTURE_UNAPPROVED_MS = 3 * 3_600_000
export const PENDING_CAPTURE_MAX_AGE_MS = 72 * 3_600_000
/**
 * 扣款后付款回调通常几分钟内到达（预发实测可延迟 2 分钟以上）。扣款满这段时间本地仍未入账，
 * 才由本任务按平台扣款补入账并告警，避免正常付款被当成回调没有完成入账。
 */
export const PENDING_CAPTURE_WEBHOOK_GRACE_MS = 10 * 60_000
/** 补入账时读取扣款详情的截止时间；只用于这次只读查询，订单查询、取令牌与扣款请求不设截止 */
export const PENDING_CAPTURE_DETAIL_TIMEOUT_MS = 15_000
export const PENDING_CAPTURE_LIMIT = 50
/** 本任务按平台扣款补入账的审计动作（每个购买至多一条，与入账同一事务提交） */
export const PENDING_CAPTURE_RECORDED_ACTION = 'billing.paypal.cron_recorded'
/** 平台可能已扣款而本地无法入账、需人工核对的审计动作（每个购买至多一条） */
export const PENDING_CAPTURE_UNRECORDED_ACTION = 'billing.paypal.unrecorded'

/** 运营告警：sourceId 为购买 ID，登记与运营通知都按「事件 + sourceId」去重，同一订单每种告警只登记一次 */
export interface PendingCaptureNotice {
  event: 'payment.recovered' | 'payment.unrecorded'
  sourceId: string
  workspaceId: string
  amount: number
  currency: string
}

export interface PendingCaptureResult extends CronResult {
  captured: number
  /** 平台已扣款、本地仍待付款，由本任务补入账的购买数 */
  recorded: number
  failedPurchases: number
  /** 本轮实际入队的告警数 */
  notified: number
}

type PendingPurchase = typeof purchase.$inferSelect

/**
 * 按平台扣款补入账：与 PAYMENT.CAPTURE.COMPLETED 回调用同一个远端快照函数（getPayment）生成同一个
 * payment.succeeded 事件，走同一条入账路径。付款按平台扣款编号唯一、积分按付款唯一，且都在空间计费锁内，
 * 所以回调先到、本任务先到、两者同时到或重复运行，都只入账一次、只发一次积分。
 */
async function recordCapturedPurchase(
  ctx: BillingServiceContext,
  row: PendingPurchase,
  paid: PaymentSnapshot,
) {
  if (paid.kind !== 'one_time' || paid.providerOrderId !== row.providerOrderId)
    throw new Error('PayPal capture does not belong to this purchase')
  // 只有完整扣款（未退款）才自动入账；部分退款等情况交人工核对
  if (paid.status !== 'succeeded')
    throw new Error('PayPal capture is not a plain completed payment')
  const event: NormalizedEvent = {
    provider: 'paypal',
    type: 'payment.succeeded',
    occurredAt: paid.paidAt,
    payment: paid,
    raw: paid.raw,
  }
  const prepared = await prepareBillingEvents([event], ctx.db, ctx.providers)
  return ctx.db.transaction(async (tx) => {
    // 先取空间计费锁（与回调同一把，可重入）：并发的回调要么已提交、要么等本事务结束，入账前检查才可靠
    await lockWorkspaceBilling(tx, row.workspaceId)
    const [before] = await tx
      .select({ id: payment.id })
      .from(payment)
      .where(
        and(eq(payment.provider, 'paypal'), eq(payment.providerPaymentId, paid.providerPaymentId)),
      )
    await applyBillingEvent(tx, event, prepared)
    const [after] = await tx
      .select({ status: purchase.status })
      .from(purchase)
      .where(eq(purchase.id, row.id))
    // 只有本任务把待付款改为已入账时才记审计并登记告警；回调已先入账时什么也不报
    if (before || after?.status !== 'paid') return false
    await tx.insert(auditLog).values({
      workspaceId: row.workspaceId,
      action: PENDING_CAPTURE_RECORDED_ACTION,
      targetType: 'purchase',
      targetId: row.id,
      meta: {
        providerOrderId: row.providerOrderId,
        providerPaymentId: paid.providerPaymentId,
        amount: paid.amount,
        currency: paid.currency,
        paidAt: paid.paidAt.toISOString(),
      },
    })
    await stageOperationsNotice(tx, {
      event: 'payment.recovered',
      sourceId: row.id,
      workspaceId: row.workspaceId,
      amount: paid.amount,
      currency: paid.currency,
    })
    return true
  })
}

/**
 * 记一次「可能已扣款但无法入账、需人工核对」：在空间计费锁内复查订单仍待付款，登记告警（按购买唯一），
 * 首次登记时写审计。回调已先入账或之前已登记过时什么也不做。
 */
async function flagUnrecorded(ctx: BillingServiceContext, row: PendingPurchase, reason: unknown) {
  return ctx.db.transaction(async (tx) => {
    await lockWorkspaceBilling(tx, row.workspaceId)
    const [current] = await tx
      .select({ status: purchase.status })
      .from(purchase)
      .where(eq(purchase.id, row.id))
    if (current?.status !== 'pending') return false
    const [staged] = await tx
      .insert(operationsOutbox)
      .values({
        dedupeKey: `payment.unrecorded:${row.id}`,
        event: 'payment.unrecorded',
        sourceId: row.id,
        workspaceId: row.workspaceId,
        amount: row.amount,
        currency: row.currency,
      })
      .onConflictDoNothing({ target: operationsOutbox.dedupeKey })
      .returning({ id: operationsOutbox.id })
    if (!staged) return false
    await tx.insert(auditLog).values({
      workspaceId: row.workspaceId,
      action: PENDING_CAPTURE_UNRECORDED_ACTION,
      targetType: 'purchase',
      targetId: row.id,
      meta: {
        providerOrderId: row.providerOrderId,
        amount: row.amount,
        currency: row.currency,
        reason: billingErrorMessage(reason),
      },
    })
    return true
  })
}

/** 扣款处理中（如电子支票清算，可能超过 72 小时）：钱可能在路上，账务只等待、不判失败 */
const CAPTURE_SETTLING = 'PENDING'
/** 扣款被拒或失败：账务上等同没有成功扣款 */
const CAPTURE_DECLINED = new Set(['DECLINED', 'FAILED'])

/**
 * 已批准未 capture 的 PayPal 一次性订单由后台补 capture（design D4）；平台已扣款而本地仍待付款
 * （付款回调没有完成入账）时按平台扣款补入账并告警。
 *
 * 扣款与账务分开判断：
 * - 扣款：何时、对哪些订单发起扣款与引入兜底前完全相同。原来「超过 72 小时」与「订单查询 404」会把订单
 *   判失败、从此不再扣款；现在改为写 capture_closed_at 关闭扣款资格（回跳页同样检查），账务仍待核对。
 * - 账务：只有平台明确给出「未扣款」才判失败；查询失败（含 404、认证失败）一律视为未知，
 *   保留待付款、下一轮再查，超过 72 小时的对该订单告警一次。
 * 远端调用都在事务外；标记 failed 一律带 `status='pending'` 条件，不覆盖已入账的购买。
 * 每轮按 updated_at 轮转，已检查（含出错）的行刷新 updated_at，等待中的订单不会挤占后续批次。
 * 末尾投递待发告警（operations_outbox）。
 */
export async function runPendingCaptures(
  ctx: BillingServiceContext,
  now = new Date(),
  // workspaceIds 见 CronScope：范围外的购买不处理，范围外的待发告警不投递
  options: CronOptions &
    CronScope & {
      limit?: number
      /** 运营告警入队（jobs 接 events 队列），失败须抛错：待发记录退避后重试 */
      notify?: (notice: PendingCaptureNotice) => Promise<void>
    } = {},
): Promise<PendingCaptureResult> {
  const result: PendingCaptureResult = {
    processed: 0,
    failures: [],
    captured: 0,
    recorded: 0,
    failedPurchases: 0,
    notified: 0,
  }
  const provider = ctx.providers.paypal
  if (!ctx.enabledProviders.includes('paypal') || provider?.id !== 'paypal') return result
  const limit = options.limit ?? PENDING_CAPTURE_LIMIT
  const oldest = new Date(now.getTime() - PENDING_CAPTURE_MAX_AGE_MS)
  const markFailed = async (id: string) => {
    const updated = await ctx.db
      .update(purchase)
      .set({ status: 'failed' })
      .where(and(eq(purchase.id, id), eq(purchase.status, 'pending')))
      .returning({ id: purchase.id })
    result.failedPurchases += updated.length
  }
  const touch = (id: string) =>
    ctx.db
      .update(purchase)
      .set({ updatedAt: now })
      .where(and(eq(purchase.id, id), eq(purchase.status, 'pending')))
  const closeCapture = (id: string) =>
    ctx.db
      .update(purchase)
      .set({ captureClosedAt: now })
      .where(
        and(eq(purchase.id, id), eq(purchase.status, 'pending'), isNull(purchase.captureClosedAt)),
      )
  // 原来这里把超过 72 小时的待付款一律判失败（从此不再扣款）；现在只关闭扣款资格，账务继续核对
  await ctx.db
    .update(purchase)
    .set({ captureClosedAt: now })
    .where(
      and(
        eq(purchase.provider, 'paypal'),
        eq(purchase.status, 'pending'),
        lt(purchase.createdAt, oldest),
        isNull(purchase.captureClosedAt),
        workspaceScope(purchase.workspaceId, options.workspaceIds),
      ),
    )
  const rows = await ctx.db
    .select()
    .from(purchase)
    .where(
      and(
        eq(purchase.provider, 'paypal'),
        eq(purchase.status, 'pending'),
        lte(purchase.createdAt, new Date(now.getTime() - PENDING_CAPTURE_MIN_AGE_MS)),
        workspaceScope(purchase.workspaceId, options.workspaceIds),
      ),
    )
    .orderBy(asc(purchase.updatedAt), asc(purchase.id))
    .limit(limit)
  for (const row of rows) {
    const age = now.getTime() - row.createdAt.getTime()
    const expired = row.createdAt < oldest
    try {
      let order: OrderSnapshot
      try {
        order = await provider.getOrder(row.providerOrderId)
      } catch (error) {
        // 原来 404 会判失败、从此不再扣款：保留「不再扣款」，但 404 也可能是权限或认证问题，账务不判失败
        if (error instanceof PayPalHttpError && error.status === 404) await closeCapture(row.id)
        if (expired) await flagUnrecorded(ctx, row, error)
        throw error
      }
      // 扣款：条件与原来相同（已批准、扣款资格未关闭），与扣款记录的状态无关
      if (!row.captureClosedAt && order.remoteStatus === 'APPROVED') {
        try {
          await capturePurchase(ctx, row)
          result.captured++
        } catch (error) {
          // 拒付由买家在返回页按 retryUrl 处理；后台不重复报警，下一轮订单状态变化后再处理
          if (!(error instanceof AppError && error.code === 'BILLING_PAYMENT_DECLINED')) throw error
        }
      }
      // 账务：按扣款记录的原始状态分流
      const capture = order.capture
      if (capture?.status === 'COMPLETED') {
        if (now.getTime() - capture.createdAt.getTime() >= PENDING_CAPTURE_WEBHOOK_GRACE_MS) {
          try {
            const paid = await provider.getPayment(
              { kind: 'one_time', providerPaymentId: capture.id },
              { timeoutMs: PENDING_CAPTURE_DETAIL_TIMEOUT_MS },
            )
            if (await recordCapturedPurchase(ctx, row, paid)) result.recorded++
          } catch (error) {
            // 平台说已扣款，本地却入不了账：保留待付款，同一订单只提醒一次，恢复后下一轮照常入账
            await flagUnrecorded(ctx, row, error)
            throw error
          }
          result.processed++
          continue
        }
        // 刚扣款，回调可能还在路上
      } else if (
        capture &&
        capture.status !== CAPTURE_SETTLING &&
        !CAPTURE_DECLINED.has(capture.status)
      ) {
        // 部分退款、全额退款或未知扣款状态：不自动入账、不判失败，交人工核对一次
        await flagUnrecorded(ctx, row, new Error(`PayPal capture status ${capture.status}`))
      } else if (
        capture?.status !== CAPTURE_SETTLING &&
        (expired ||
          order.remoteStatus === 'VOIDED' ||
          (age > PENDING_CAPTURE_UNAPPROVED_MS &&
            (order.remoteStatus === 'CREATED' || order.remoteStatus === 'PAYER_ACTION_REQUIRED')))
      ) {
        // 平台明确未扣款：超过 72 小时仍无扣款、已作废、或 3 小时仍未批准
        await markFailed(row.id)
        result.processed++
        continue
      }
      await touch(row.id)
      result.processed++
    } catch (error) {
      // 刷新轮转时间：持续失败的订单不占住每轮名额
      await touch(row.id)
      await failed(ctx.db, result, options, 'pending_capture', row.workspaceId, row.id, error)
    }
  }
  const { notify } = options
  // 测试范围原样传给待发投递（生产不传）
  const outboxScope = options.workspaceIds ? { workspaceIds: options.workspaceIds } : {}
  if (notify) {
    const flushed = await flushOperationsOutbox(
      ctx.db,
      now,
      (notice) => notify(notice as PendingCaptureNotice),
      async (row) => {
        // 待核对告警发出前重查：订单已在别处完成入账或判定，就不再报「仍待付款」
        if (row.event !== 'payment.unrecorded') return true
        const [current] = await ctx.db
          .select({ status: purchase.status })
          .from(purchase)
          .where(eq(purchase.id, row.sourceId))
        return current?.status === 'pending'
      },
      outboxScope,
    )
    result.notified = flushed.sent
    for (const failure of flushed.failed)
      result.failures.push({
        job: failure.dead ? 'pending_capture_notice_dead' : 'pending_capture_notice',
        workspaceId: '',
        targetId: failure.dedupeKey,
        error: failure.error,
      })
  }
  return result
}
