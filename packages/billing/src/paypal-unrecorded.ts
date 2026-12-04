import { auditLog, type Database, organization, plan, purchase } from '@xuanxue/db'
import { and, asc, eq, gte, inArray, lte, sql } from 'drizzle-orm'
import { billingErrorMessage } from './errors.ts'
import { isPayPalTokenFailure, PayPalHttpError } from './paypal/transport.ts'
import type { PaymentProvider } from './provider.ts'

/**
 * 每日只读发现「PayPal 已扣款而本地未入账」并告警（change add-paypal-payment-alerts）。
 *
 * jobs 用单独的每日触发调用，与补扣款任务完全分开：不改任何订单（状态与 updated_at 都不动），
 * 不入账、不发起扣款。对 PayPal 只做订单查询；调用方传入只读扫描专用的 provider
 * （独立的令牌缓存键、带截止的 fetch）。共用请求层只为诊断记下取令牌失败（按异常对象身份）与错误名，请求与取令牌的行为不变。
 *
 * 每次运行把近 35 天本地未入账（待付款或已判失败）的 PayPal 订单逐个查一遍；PayPal 显示已扣款且过了
 * 宽限期的发告警。同一订单每个 UTC 日最多告警一次（入队成功后写审计 `billing.paypal.unrecorded_alerted`，
 * 当天再遇到就跳过）；投递标识为「订单 + UTC 日期」，仍未处理的订单第二天会再提醒。
 * 整轮有时间预算：数据库读写、PayPal 查询与入队都只在剩余预算内等待，用完即停、记为未查完并正常返回。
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
  /**
   * 投递标识 `<本站订单 ID>:<UTC 日期>`：运营通知按「事件 + sourceId」去重，同一订单同一天只送一次，
   * 第二天标识不同、照常送达
   */
  sourceId: string
  /** 本站购买 ID（后台「一次性购买」里的订单 ID） */
  orderId: string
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
  /** 时间预算用完、本次没查到的订单数 */
  deferred: number
  /** 整轮时间预算用完（或准备阶段超时、出错）：本次没查完，已提前结束 */
  incomplete: boolean
  failures: UnrecordedScanFailure[]
}

/**
 * 一笔查不完的订单（或整轮准备失败，targetId 为 `scan`）。
 * - `token`：取访问令牌失败（与查订单失败分开记录）
 * - `order`：向 PayPal 查订单失败
 * - `notify`：查到已扣款，但告警入队或记录失败
 * - `scan`：整轮准备阶段失败
 * `token` / `order` 只带固定文案、PayPal 的 HTTP 状态码与常量格式的错误名，不带原异常消息
 * （异常消息可能含订单号、金额、付款人信息或令牌）；`notify` / `scan` 的 `error` 只进汇总，不逐条写日志。
 */
export interface UnrecordedScanFailure {
  targetId: string
  stage: 'token' | 'order' | 'notify' | 'scan'
  error: string
  statusCode?: number
  errorName?: string
}

/** PayPal 订单接口返回 404：本站已判失败或未付款的订单在 PayPal 那边也不存在，算查过、没扣款 */
function isOrderNotFound(error: unknown) {
  return error instanceof PayPalHttpError && !isPayPalTokenFailure(error) && error.status === 404
}

const LOOKUP_FAILURE_TEXT = {
  token: 'PayPal access token request failed',
  order: 'PayPal order lookup failed',
} as const

function lookupFailure(targetId: string, error: unknown): UnrecordedScanFailure {
  const stage = isPayPalTokenFailure(error) ? 'token' : 'order'
  return {
    targetId,
    stage,
    error: LOOKUP_FAILURE_TEXT[stage],
    ...(error instanceof PayPalHttpError
      ? {
          statusCode: error.status,
          ...(error.errorName ? { errorName: error.errorName } : {}),
        }
      : {}),
  }
}

/** 本轮时间预算用完：停止后续查询与发送 */
class ScanBudgetExceeded extends Error {
  constructor() {
    super('PayPal unrecorded scan ran out of time')
    this.name = 'ScanBudgetExceeded'
  }
}

/** 最多等 ms 毫秒；到点抛出 error（底层请求不一定被取消，本任务不再等它） */
function withDeadline<T>(work: Promise<T>, ms: number, error: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(error()), Math.max(0, ms))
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
  const result: UnrecordedScanResult = {
    checked: 0,
    alerted: 0,
    deferred: 0,
    incomplete: false,
    failures: [],
  }
  const provider = ctx.providers.paypal
  const { notify } = options
  if (!ctx.enabledProviders.includes('paypal') || provider?.id !== 'paypal' || !notify)
    return result
  const clock = options.clock ?? Date.now
  const startedAt = clock()
  const budget = options.budgetMs ?? UNRECORDED_SCAN_BUDGET_MS
  const remaining = () => budget - (clock() - startedAt)
  /** 本轮的「此刻」：起点 now 加上已用时间 */
  const current = () => new Date(now.getTime() + (clock() - startedAt))
  /**
   * 本任务的每一步（数据库读写、PayPal 查询、入队）都只在剩余预算内等待；开始前与等待结束后都复查剩余时间，
   * 结果在预算之后才拿到的一律按超时处理（抛 ScanBudgetExceeded，记未查完），不论结果是什么。
   */
  const step = async <T>(work: () => Promise<T>, limit = Number.POSITIVE_INFINITY): Promise<T> => {
    const left = remaining()
    if (left <= 0) throw new ScanBudgetExceeded()
    const value =
      limit < left
        ? await withDeadline(work(), limit, () => new Error('PayPal order lookup timed out'))
        : await withDeadline(work(), left, () => new ScanBudgetExceeded())
    if (remaining() <= 0) throw new ScanBudgetExceeded()
    return value
  }
  const scope = options.workspaceIds
    ? options.workspaceIds.length
      ? inArray(purchase.workspaceId, [...options.workspaceIds])
      : sql`false`
    : undefined
  const day = now.toISOString().slice(0, 10)

  let candidates: {
    row: typeof purchase.$inferSelect
    site: string
    pack: string
    credits: number
    expiryDays: number | null
  }[]
  let alertedToday: Set<string | null>
  try {
    candidates = await step(() =>
      ctx.db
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
        .orderBy(asc(purchase.createdAt), asc(purchase.id)),
    )
    if (!candidates.length) return result
    // 当天（UTC）已告警的订单跳过：一次按空间索引批量读取
    const dayStart = new Date(`${day}T00:00:00.000Z`)
    alertedToday = new Set(
      (
        await step(() =>
          ctx.db
            .select({ targetId: auditLog.targetId })
            .from(auditLog)
            .where(
              and(
                inArray(auditLog.workspaceId, [
                  ...new Set(candidates.map((c) => c.row.workspaceId)),
                ]),
                eq(auditLog.action, UNRECORDED_ALERTED_ACTION),
                inArray(
                  auditLog.targetId,
                  candidates.map((c) => c.row.id),
                ),
                gte(auditLog.createdAt, dayStart),
              ),
            ),
        )
      ).map((entry) => entry.targetId),
    )
  } catch (error) {
    // 准备阶段超时或出错：记为未查完，正常结束（不让触发报失败）
    result.incomplete = true
    result.failures.push({ targetId: 'scan', stage: 'scan', error: billingErrorMessage(error) })
    return result
  }

  for (const [index, { row, site, pack, credits, expiryDays }] of candidates.entries()) {
    if (alertedToday.has(row.id)) continue
    if (remaining() <= 0) {
      result.incomplete = true
      result.deferred += candidates.slice(index).filter((c) => !alertedToday.has(c.row.id)).length
      break
    }
    result.checked++
    let stage: 'order' | 'notify' = 'order'
    try {
      let order: Awaited<ReturnType<typeof provider.getOrder>>
      try {
        order = await step(() => provider.getOrder(row.providerOrderId), UNRECORDED_SCAN_TIMEOUT_MS)
      } catch (error) {
        // 本站已判失败或未付款、PayPal 也找不到这笔订单：查过、没扣款，不算失败、不告警
        if (isOrderNotFound(error)) continue
        throw error
      }
      stage = 'notify'
      const capture = firstCapture(order.raw)
      if (
        !capture ||
        !PAID_CAPTURE.has(capture.status) ||
        current().getTime() - capture.createdAt.getTime() < UNRECORDED_SCAN_GRACE_MS
      )
        continue
      // 查询期间回调可能已入账：发告警前再看一次本地状态
      const [local] = await step(() =>
        ctx.db.select({ status: purchase.status }).from(purchase).where(eq(purchase.id, row.id)),
      )
      if (local?.status !== 'pending' && local?.status !== 'failed') continue
      // 入队受预算约束：开始前预算已用完就不发
      if (remaining() <= 0) throw new ScanBudgetExceeded()
      await withDeadline(
        notify({
          event: 'payment.unrecorded',
          sourceId: `${row.id}:${day}`,
          orderId: row.id,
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
        }),
        remaining(),
        () => new ScanBudgetExceeded(),
      )
      // 告警已发出：记录必须写完（不再受预算打断，只设兜底等待上限），写完再复查剩余时间
      await withDeadline(
        ctx.db.insert(auditLog).values({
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
        }),
        UNRECORDED_SCAN_TIMEOUT_MS,
        () => new Error('Recording the alert timed out'),
      )
      result.alerted++
      if (remaining() <= 0) {
        result.incomplete = true
        result.deferred += candidates
          .slice(index + 1)
          .filter((c) => !alertedToday.has(c.row.id)).length
        break
      }
    } catch (error) {
      if (error instanceof ScanBudgetExceeded) {
        // 预算用完：这一单与之后的都留到下一次运行
        result.incomplete = true
        result.deferred += candidates.slice(index).filter((c) => !alertedToday.has(c.row.id)).length
        break
      }
      // 查询失败或入队失败：不写已告警记录，下一次运行再试
      result.failures.push(
        stage === 'order'
          ? lookupFailure(row.id, error)
          : { targetId: row.id, stage, error: billingErrorMessage(error) },
      )
    }
  }
  return result
}
