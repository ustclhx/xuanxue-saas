// biome-ignore-all lint/plugin: Cross-workspace system audit markers have no workspace owner.
import {
  COMPENSATION_LIMIT,
  CREDIT_EXPIRATION_CAP,
  type CronFailure,
  clearResolvedRefundContacts,
  createPaymentRuntime,
  flushRefundNotifications,
  HOLD_SWEEP_CAP,
  type PaymentRuntimeEnv,
  PENDING_CAPTURE_LIMIT,
  REFUND_CONTACT_CLEANUP_CAP,
  REFUND_NOTIFICATION_LIMIT,
  runAnnualGrants,
  runCreditExpiration,
  runCreditReconciliation,
  runHoldSweep,
  runPendingCaptures,
  runPendingCompensations,
  runSubscriptionReconciliation,
  SUBSCRIPTION_CANCEL_CAP,
  scanUnrecordedPayPalPayments,
  UNRECORDED_SCAN_LIMIT,
} from '@xuanxue/billing'
import { plausibleSite, type SiteId, siteBrandName } from '@xuanxue/config'
import { auditLog, type Database, webhookEvent } from '@xuanxue/db'
import type { EmailQueueMessage } from '@xuanxue/email/queue'
import type { DatabaseAccess, KeyValueStore, QueueProducer } from '@xuanxue/platform'
import { type BulkJobDefinition, defineBulkJob, utcDay } from '@xuanxue/shared/bulk-job'
import { log, withRequestId } from '@xuanxue/shared/log'
import { and, asc, eq, inArray, notExists, sql } from 'drizzle-orm'
import templateConfig from '../../../template.config.ts'
import { enqueueOperations, runBulkJob, type WithGuard } from './bulk-jobs.ts'
import type { ServerAnalyticsTarget } from './notifications/analytics.ts'

export const BILLING_HOURLY_CRON = '0 * * * *'
export const BILLING_RETRY_CRON = '*/10 * * * *'
export const BILLING_DAILY_CRON = '0 4 * * *'
export const BILLING_POSTPROCESS_ACTION = 'billing.webhook_postprocessed'
export const BILLING_RECOVERY_LIMIT = 100
export interface BillingEnv {
  config: Readonly<PaymentRuntimeEnv>
  db: DatabaseAccess
  cache: KeyValueStore
  emailQueue: QueueProducer<EmailQueueMessage>
  eventsQueue?: QueueProducer<unknown>
  /** 服务端埋点目标；未配置时事件被确认丢弃，付款真相仍在数据库 */
  analytics?: ServerAnalyticsTarget | null
}

/** Cloudflare 与 Node 入口共用：模板关闭、未配置或缺站点地址时不投递。 */
export function serverAnalyticsTarget(env: {
  APP_URL?: string | undefined
  PLAUSIBLE_DOMAIN?: string | undefined
  PLAUSIBLE_HOST?: string | undefined
  PLAUSIBLE_SITES?: string | undefined
}): ServerAnalyticsTarget | null {
  const site = plausibleSite(templateConfig.features.analytics, env)
  return site && env.APP_URL ? { site, appUrl: env.APP_URL } : null
}

// Bindings and database clients belong to each invocation, never to module state.
export function createBillingContext(env: BillingEnv) {
  const db = env.db.business()
  const { providers } = createPaymentRuntime(env.config, templateConfig.billing.providers, {
    cache: env.cache,
    db,
  })
  return {
    db,
    providers,
    mail: {
      db,
      queue: {
        async send(message: EmailQueueMessage) {
          await env.emailQueue.send(message)
        },
      },
      appName: (locale: string | null, site: SiteId) => siteBrandName(templateConfig, site, locale),
      supportEmail: (_locale: string | null, site: SiteId) =>
        templateConfig.sites[site].supportEmail,
    },
  }
}
type BillingContext = ReturnType<typeof createBillingContext>

/** 只读扫描的 PayPal 请求截止时间（真实中止，含取令牌）；只用于 paypal_unrecorded_scan */
export const SCAN_REQUEST_TIMEOUT_MS = 10_000

/** 只读扫描专用 provider：与补扣款共用配置与令牌缓存，但请求走带截止的 fetch，共用的请求代码不改 */
export function createScanProviders(env: BillingEnv, db: BillingContext['db']) {
  const timedFetch: typeof fetch = (input, init) =>
    fetch(input, { ...init, signal: AbortSignal.timeout(SCAN_REQUEST_TIMEOUT_MS) })
  return createPaymentRuntime(env.config, templateConfig.billing.providers, {
    cache: env.cache,
    db,
    fetch: timedFetch,
  }).providers
}
type JobResult = { failures?: readonly unknown[]; failed?: number } | { cleared: number }

/** Attempt independent jobs even if one fails; expose only job names and failure counts. */
export async function runBillingJobs(jobs: readonly [string, () => Promise<JobResult>][]) {
  const failures: string[] = []
  for (const [name, run] of jobs) {
    try {
      const result = await run()
      const count = ('failures' in result ? result.failures?.length : 0) ?? 0
      const failed = ('failed' in result ? result.failed : 0) ?? 0
      if (count + failed > 0) failures.push(`${name} (${count + failed})`)
    } catch {
      failures.push(name)
    }
  }
  if (failures.length) throw new Error(`Billing jobs failed: ${failures.join(', ')}`)
}

async function completed(db: Database, deliveryId: string) {
  const [marker] = await db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(and(eq(auditLog.targetId, deliveryId), eq(auditLog.action, BILLING_POSTPROCESS_ACTION)))
  return Boolean(marker)
}

/** Read committed deliveries only: no normalization, webhook replay, payment or credit writes. */
export async function postprocessBillingDelivery(context: BillingContext, deliveryId: string) {
  const [delivery] = await context.db
    .select()
    .from(webhookEvent)
    .where(eq(webhookEvent.id, deliveryId))
  if (!delivery || !['processed', 'ignored'].includes(delivery.status))
    throw new Error('Billing delivery is not committed')
  if (await completed(context.db, deliveryId)) return
  // Queue acceptance must precede the marker; failed external sends remain recoverable.
  await runBillingJobs([
    ['refund_notifications', () => flushRefundNotifications(context.mail)],
    ['compensation', () => runPendingCompensations(context)],
  ])
  await context.db.insert(auditLog).values({
    action: BILLING_POSTPROCESS_ACTION,
    targetType: 'webhook_event',
    targetId: deliveryId,
  })
}

export async function recoverBillingDeliveries(context: BillingContext) {
  const rows = await context.db
    .select({ id: webhookEvent.id })
    .from(webhookEvent)
    .where(
      and(
        inArray(webhookEvent.status, ['processed', 'ignored']),
        notExists(
          context.db
            .select({ id: auditLog.id })
            .from(auditLog)
            .where(
              and(
                eq(auditLog.targetId, sql`${webhookEvent.id}::text`),
                eq(auditLog.action, BILLING_POSTPROCESS_ACTION),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(webhookEvent.processedAt), asc(webhookEvent.id))
    .limit(BILLING_RECOVERY_LIMIT)
  const failures: string[] = []
  for (const row of rows) {
    try {
      await postprocessBillingDelivery(context, row.id)
    } catch {
      failures.push(row.id)
    }
  }
  return { failures }
}

export interface BillingScheduleFeatures {
  billing: boolean
  credits: boolean
}

/** 每轮最多发送的对账失败明细告警；其余合并为一条汇总（add-ops-safeguards D2 #9） */
export const RECONCILIATION_ALERT_CAP = 10

/**
 * 对账告警：每轮最多 10 条明细，超出部分在本轮结束时合并为 1 条含失败总数的汇总。
 * sourceId 只由「对账 + UTC 日 + 序号」组成，当天重跑或重放产生相同的 sourceId，
 * 运维通知消费者按审计标记跳过，因此每天最多 10 条明细与 1 条汇总。
 */
export function reconciliationAlerts(
  eventsQueue: QueueProducer<unknown> | undefined,
  now: Date,
  cap = RECONCILIATION_ALERT_CAP,
) {
  const day = utcDay(now)
  let total = 0
  return {
    alert: async (failure: Pick<CronFailure, 'workspaceId'>) => {
      total++
      if (total > cap) return
      await enqueueOperations(eventsQueue, [
        {
          event: 'reconciliation.failed',
          sourceId: `reconciliation:${day}:${total}`,
          workspaceId: failure.workspaceId,
        },
      ])
    },
    async flush() {
      if (total <= cap) return
      log.warn('job.cap_reached', { job: 'reconciliation_alerts', processed: cap, total })
      await enqueueOperations(eventsQueue, [
        { event: 'reconciliation.failed', sourceId: `reconciliation:${day}:summary`, count: total },
      ])
    },
  }
}

interface BillingJobContext {
  db: Database
  /** 未启用支付时为空；requires 含 billing 的任务才会运行 */
  billing: BillingContext | undefined
  now: Date
  alert: (failure: CronFailure) => Promise<void>
  eventsQueue: QueueProducer<unknown> | undefined
  /** 只读扫描专用的支付 provider：每个 PayPal 请求（含取令牌）带真实截止，补扣款等任务不用它 */
  scanProviders: BillingContext['providers'] | undefined
}
type BillingJob = BulkJobDefinition<BillingJobContext, JobResult & WithGuard> & {
  readonly cron: string
  readonly requires: readonly ('billing' | 'credits')[]
}

function payments(context: BillingJobContext) {
  if (!context.billing) throw new Error('Billing context unavailable')
  return context.billing
}

/**
 * 计费子任务的唯一登记处：runBillingSchedule 只遍历这个数组，守卫测试（bulk-jobs.guard.test.ts）
 * 也从这里枚举，与 docs/bulk-jobs.md 双向核对。数组顺序即同一触发器内的执行顺序。
 */
export const BILLING_JOBS: readonly BillingJob[] = [
  {
    ...defineBulkJob<BillingJobContext, JobResult & WithGuard>({
      id: 'credit_expiration',
      safety: {
        kind: 'destroy-credit',
        cap: CREDIT_EXPIRATION_CAP,
        capUnit: '空间',
        order: '最早到期批次的 expires_at 升序，再按空间 ID',
        timeGuard:
          '数据库时钟为基准、应用时钟偏差 ≤5 分钟；只处理 expires_at 在下限与基准之间的批次',
      },
      run: (c) => runCreditExpiration(c.db, c.now),
    }),
    cron: BILLING_HOURLY_CRON,
    requires: ['credits'],
  },
  {
    ...defineBulkJob<BillingJobContext, JobResult & WithGuard>({
      id: 'annual_grants',
      safety: {
        kind: 'none',
        reason:
          '发放年付月度积分；同事务内的追溯过期只作用于本轮发放的空间，过期语义与 credit_expiration 相同',
      },
      run: (c) =>
        runAnnualGrants(payments(c).db, c.now, {
          subscriptionCreditGraceHours: templateConfig.billing.subscriptionCreditGraceHours,
        }),
    }),
    cron: BILLING_HOURLY_CRON,
    requires: ['credits', 'billing'],
  },
  {
    ...defineBulkJob<BillingJobContext, JobResult & WithGuard>({
      id: 'hold_sweep',
      safety: {
        kind: 'destroy-credit',
        cap: HOLD_SWEEP_CAP,
        capUnit: '条预扣',
        order: 'expires_at 升序，再按 ID',
        timeGuard:
          '数据库时钟为基准、应用时钟偏差 ≤5 分钟；只处理 expires_at 在下限与基准之间的预扣',
      },
      run: (c) => runHoldSweep(c.db, c.now),
    }),
    cron: BILLING_RETRY_CRON,
    requires: ['credits'],
  },
  {
    ...defineBulkJob<BillingJobContext, JobResult & WithGuard>({
      id: 'delivery_recovery',
      safety: {
        kind: 'none',
        reason: `只补跑已提交 webhook 的后处理（每轮 ${BILLING_RECOVERY_LIMIT} 条）；其中的退款邮件与补偿取消由 refund_notifications、compensation 各自的上限与时间防护约束`,
      },
      run: (c) => recoverBillingDeliveries(payments(c)),
    }),
    cron: BILLING_RETRY_CRON,
    requires: ['billing'],
  },
  {
    ...defineBulkJob<BillingJobContext, JobResult & WithGuard>({
      id: 'compensation',
      safety: {
        kind: 'external-write',
        cap: COMPENSATION_LIMIT,
        capUnit: '个补偿任务',
        order: 'created_at 升序，再按 ID',
        timeGuard:
          '数据库时钟为基准、应用时钟偏差 ≤5 分钟；只领取 created_at 在下限与基准之间的任务',
      },
      run: (c) => runPendingCompensations(payments(c)),
    }),
    cron: BILLING_RETRY_CRON,
    requires: ['billing'],
  },
  // 项目扩展（enable-paypal-checkout D4）：已批准但买家未回到站点的 PayPal 订单补 capture
  {
    ...defineBulkJob<BillingJobContext, JobResult & WithGuard>({
      id: 'pending_captures',
      safety: {
        kind: 'external-write',
        cap: PENDING_CAPTURE_LIMIT,
        capUnit: '个待 capture 订单',
        order: 'updated_at 升序，再按 ID',
        timeGuard:
          '应用时钟；只查询创建 10 分钟至 72 小时内的待付款 PayPal 订单，超过 72 小时的只在本地标记失败、不调用平台',
      },
      run: (c) =>
        runPendingCaptures(
          { ...payments(c), enabledProviders: templateConfig.billing.providers },
          c.now,
        ),
    }),
    cron: BILLING_RETRY_CRON,
    requires: ['billing'],
  },
  {
    ...defineBulkJob<BillingJobContext, JobResult & WithGuard>({
      id: 'refund_notifications',
      safety: {
        kind: 'send',
        cap: REFUND_NOTIFICATION_LIMIT,
        capUnit: '封邮件',
        order: 'updated_at 升序，再按 ID',
        timeGuard:
          '数据库时钟为基准、应用时钟偏差 ≤5 分钟；只发送 updated_at 在下限与基准之间的申请',
      },
      run: (c) => flushRefundNotifications(payments(c).mail),
    }),
    cron: BILLING_RETRY_CRON,
    requires: ['billing'],
  },
  // 项目扩展（add-paypal-payment-alerts）：只读发现 PayPal 已扣款而本地未入账的订单并告警。
  // 排在本组已有任务之后，不改补扣款的候选、名额与顺序，不写订单。
  {
    ...defineBulkJob<BillingJobContext, JobResult & WithGuard>({
      id: 'paypal_unrecorded_scan',
      safety: {
        kind: 'send',
        cap: UNRECORDED_SCAN_LIMIT,
        capUnit: '个订单的只读查询（每单至多一条告警）',
        order: '订单创建时间升序，再按 ID',
        timeGuard:
          '应用时钟；只查创建满 20 分钟仍待付款、或一小时内被判失败的 PayPal 订单，扣款满 10 分钟才告警；已告警的订单（审计标记）不再查询',
      },
      run: async (c) => {
        if (!c.scanProviders) throw new Error('Billing context unavailable')
        const result = await scanUnrecordedPayPalPayments(
          {
            db: payments(c).db,
            providers: c.scanProviders,
            enabledProviders: templateConfig.billing.providers,
          },
          c.now,
          {
            // 入队失败必须抛错：不写已告警标记，租约过后重试
            notify: async (notice) => {
              if (!c.eventsQueue) throw new Error('Events queue unavailable')
              await c.eventsQueue.send(withRequestId({ v: 1, operations: [notice] }))
            },
          },
        )
        // 查询或入队失败单独记录，不计入本组维护任务的失败（不让整轮报失败）；未完成的下一轮自动重试
        if (result.failures.length || result.deferred)
          log.warn('paypal_unrecorded_scan.incomplete', {
            failures: result.failures.length,
            deferred: result.deferred,
          })
        return { processed: result.checked, failures: [] }
      },
    }),
    cron: BILLING_RETRY_CRON,
    requires: ['billing'],
  },
  {
    ...defineBulkJob<BillingJobContext, JobResult & WithGuard>({
      id: 'subscription_reconciliation',
      safety: {
        kind: 'external-write',
        cap: SUBSCRIPTION_CANCEL_CAP,
        capUnit: '次外部取消',
        order: '本地 current_period_end 升序，再按 ID',
        timeGuard: `数据库时钟为基准、应用时钟偏差 ≤5 分钟；current_period_end 早于下限的订阅不取消并告警；失败告警每轮 ≤${RECONCILIATION_ALERT_CAP} 条明细 + 1 条汇总，按 UTC 日去重`,
      },
      run: (c) =>
        runSubscriptionReconciliation(payments(c).db, payments(c).providers, {
          alert: c.alert,
          now: () => c.now,
        }),
    }),
    cron: BILLING_DAILY_CRON,
    requires: ['billing'],
  },
  {
    ...defineBulkJob<BillingJobContext, JobResult & WithGuard>({
      id: 'credit_reconciliation',
      safety: {
        kind: 'send',
        cap: RECONCILIATION_ALERT_CAP,
        capUnit: '条明细告警（与 subscription_reconciliation 共用）',
        order: '按空间 ID 对账；告警按失败发生顺序',
        timeGuard: '不按时间处理数据；告警 sourceId 为「对账 + UTC 日 + 序号」，当天重跑不重复发送',
      },
      run: (c) => runCreditReconciliation(c.db, { alert: c.alert }),
    }),
    cron: BILLING_DAILY_CRON,
    requires: ['credits'],
  },
  {
    ...defineBulkJob<BillingJobContext, JobResult & WithGuard>({
      id: 'refund_contact_cleanup',
      safety: {
        kind: 'delete',
        cap: REFUND_CONTACT_CLEANUP_CAP,
        capUnit: '条联系邮箱',
        order: '处理完成时间升序，再按 ID',
        timeGuard: `截止时间 = 数据库时钟 − 30 天（最小保留期 1 天），偏差 ≤5 分钟；完成时间早于下限的行不清空并告警`,
      },
      run: (c) => clearResolvedRefundContacts(payments(c).db, c.now),
    }),
    cron: BILLING_DAILY_CRON,
    requires: ['billing'],
  },
]

export async function runBillingSchedule(
  cron: string,
  env: BillingEnv,
  features: BillingScheduleFeatures = { billing: true, credits: true },
) {
  if (!features.billing && !features.credits) return
  if (![BILLING_HOURLY_CRON, BILLING_RETRY_CRON, BILLING_DAILY_CRON].includes(cron))
    throw new Error('Unknown billing cron')
  // 只有积分功能时不初始化支付 Provider；关闭的业务也不访问数据库。
  const billing = features.billing ? createBillingContext(env) : undefined
  const now = new Date()
  const alerts = reconciliationAlerts(env.eventsQueue, now)
  const context: BillingJobContext = {
    db: billing?.db ?? env.db.business(),
    billing,
    now,
    alert: alerts.alert,
    eventsQueue: env.eventsQueue,
    scanProviders: billing ? createScanProviders(env, billing.db) : undefined,
  }
  const jobs = BILLING_JOBS.filter(
    (job) => job.cron === cron && job.requires.every((feature) => features[feature]),
  ).map(
    (job) =>
      [job.id, () => runBulkJob(job, context, env.eventsQueue)] as [
        string,
        () => Promise<JobResult>,
      ],
  )
  try {
    return await runBillingJobs(jobs)
  } finally {
    await alerts.flush()
  }
}
