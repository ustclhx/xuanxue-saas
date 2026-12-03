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
 * 扣款后付款回调通常几分钟内到达（预发实测可延迟 2 分钟以上）。扣款超过这段时间本地仍未入账，
 * 才由本任务按平台扣款补入账并告警，避免正常付款被当成回调丢失。
 */
export const PENDING_CAPTURE_WEBHOOK_GRACE_MS = 10 * 60_000
export const PENDING_CAPTURE_LIMIT = 50
/** 本任务按平台扣款补入账的审计动作（每个购买至多一条，与入账同一事务提交） */
export const PENDING_CAPTURE_RECORDED_ACTION = 'billing.paypal.cron_recorded'
/** 平台可能已扣款而本地无法入账的审计动作；每个购买只记一次，同时只告警一次 */
export const PENDING_CAPTURE_UNRECORDED_ACTION = 'billing.paypal.unrecorded'

/** 运营告警：sourceId 为购买 ID，运营通知按「事件 + sourceId」去重，同一订单每种告警只送一次 */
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
    // 只有本任务把待付款改为已入账时才记审计并告警；回调已先入账（另一事务刚提交）时什么也不报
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
    return true
  })
}

/**
 * 已批准未 capture 的 PayPal 一次性订单由后台补 capture（design D4）；平台已扣款而本地仍待付款
 * （付款回调没到或验签失败）时按平台扣款补入账并告警。
 * 远端调用都在事务外；标记 failed 一律带 `status='pending'` 条件，不覆盖已入账的购买。
 * 超过 72 小时的订单判失败前也先查一次平台：已扣款的补入账，查询失败的保持待付款、下一轮再查。
 * 每轮按 updated_at 轮转，已检查的行刷新 updated_at，等待回调的订单不会挤占后续批次。
 */
export async function runPendingCaptures(
  ctx: BillingServiceContext,
  now = new Date(),
  options: CronOptions & {
    limit?: number
    /** 运营告警投递（jobs 接 events 队列）；投递失败不影响入账结果 */
    notify?: (notice: PendingCaptureNotice) => Promise<void>
  } = {},
): Promise<PendingCaptureResult> {
  const result: PendingCaptureResult = {
    processed: 0,
    failures: [],
    captured: 0,
    recorded: 0,
    failedPurchases: 0,
  }
  const provider = ctx.providers.paypal
  if (!ctx.enabledProviders.includes('paypal') || provider?.id !== 'paypal') return result
  const limit = options.limit ?? PENDING_CAPTURE_LIMIT
  const markFailed = async (id: string) => {
    const updated = await ctx.db
      .update(purchase)
      .set({ status: 'failed' })
      .where(and(eq(purchase.id, id), eq(purchase.status, 'pending')))
      .returning({ id: purchase.id })
    result.failedPurchases += updated.length
  }
  const notice = (event: PendingCaptureNotice['event'], row: PendingPurchase) =>
    options.notify?.({
      event,
      sourceId: row.id,
      workspaceId: row.workspaceId,
      amount: row.amount,
      currency: row.currency,
    })
  // 每个购买只记一次、告警一次；之后每轮重试失败只写通用失败审计，不再刷屏
  const unrecorded = async (row: PendingPurchase, error: unknown) => {
    const [existing] = await ctx.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(
        and(eq(auditLog.action, PENDING_CAPTURE_UNRECORDED_ACTION), eq(auditLog.targetId, row.id)),
      )
      .limit(1)
    if (existing) return
    await ctx.db.insert(auditLog).values({
      workspaceId: row.workspaceId,
      action: PENDING_CAPTURE_UNRECORDED_ACTION,
      targetType: 'purchase',
      targetId: row.id,
      meta: { providerOrderId: row.providerOrderId, error: billingErrorMessage(error) },
    })
    await notice('payment.unrecorded', row)
  }
  const rows = await ctx.db
    .select()
    .from(purchase)
    .where(
      and(
        eq(purchase.provider, 'paypal'),
        eq(purchase.status, 'pending'),
        lte(purchase.createdAt, new Date(now.getTime() - PENDING_CAPTURE_MIN_AGE_MS)),
      ),
    )
    .orderBy(asc(purchase.updatedAt), asc(purchase.id))
    .limit(limit)
  for (const row of rows) {
    const age = now.getTime() - row.createdAt.getTime()
    const expired = age > PENDING_CAPTURE_MAX_AGE_MS
    try {
      let order: OrderSnapshot
      try {
        order = await provider.getOrder(row.providerOrderId)
      } catch (error) {
        if (error instanceof PayPalHttpError && error.status === 404) {
          await markFailed(row.id)
          result.processed++
          continue
        }
        // 查询失败不判失败：订单保持待付款、下一轮再查；到期仍无法确认的提醒人工核对
        if (expired) await unrecorded(row, error)
        throw error
      }
      // 已有扣款但还在处理中（如电子支票清算，可能超过 72 小时）：钱可能在路上，不判失败，继续等
      const settling = order.status === 'pending' && Boolean(order.providerPaymentId)
      const capturedId = order.status === 'paid' ? order.providerPaymentId : null
      if (capturedId) {
        const paid = await provider.getPayment({ kind: 'one_time', providerPaymentId: capturedId })
        if (now.getTime() - paid.paidAt.getTime() >= PENDING_CAPTURE_WEBHOOK_GRACE_MS) {
          let recorded: boolean
          try {
            recorded = await recordCapturedPurchase(ctx, row, paid)
          } catch (error) {
            await unrecorded(row, error)
            throw error
          }
          if (recorded) {
            result.recorded++
            await notice('payment.recovered', row)
          }
          result.processed++
          continue
        }
        // 扣款不足宽限时间：等回调，落到下方刷新轮转时间
      } else if (!expired && order.remoteStatus === 'APPROVED') {
        try {
          await capturePurchase(ctx, row)
          result.captured++
        } catch (error) {
          // 拒付由买家在返回页按 retryUrl 处理；后台不重复报警，下一轮订单状态变化后再处理
          if (!(error instanceof AppError && error.code === 'BILLING_PAYMENT_DECLINED')) throw error
        }
      } else if (
        // 超过 72 小时仍未扣款的不再补 capture，与原规则一致
        (expired && !settling) ||
        order.remoteStatus === 'VOIDED' ||
        (age > PENDING_CAPTURE_UNAPPROVED_MS &&
          (order.remoteStatus === 'CREATED' || order.remoteStatus === 'PAYER_ACTION_REQUIRED'))
      ) {
        await markFailed(row.id)
        result.processed++
        continue
      }
      // 刚扣款、回调可能还在路上，或扣款处理中：只刷新轮转时间
      await ctx.db
        .update(purchase)
        .set({ updatedAt: now })
        .where(and(eq(purchase.id, row.id), eq(purchase.status, 'pending')))
      result.processed++
    } catch (error) {
      // 刷新轮转时间：持续失败的订单不占住每轮名额
      await ctx.db
        .update(purchase)
        .set({ updatedAt: now })
        .where(and(eq(purchase.id, row.id), eq(purchase.status, 'pending')))
      await failed(ctx.db, result, options, 'pending_capture', row.workspaceId, row.id, error)
    }
  }
  return result
}
