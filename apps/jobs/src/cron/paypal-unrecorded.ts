import {
  billingErrorDiagnostics,
  createPaymentRuntime,
  scanUnrecordedPayPalPayments,
} from '@xuanxue/billing'
import { log, withRequestId } from '@xuanxue/shared/log'
import templateConfig from '../../../../template.config.ts'
import type { BillingEnv } from '../billing.ts'

/**
 * 每日只读发现「PayPal 已扣款而本地未入账」（change add-paypal-payment-alerts）。
 * 单独占用一个每日触发，与补扣款（十分钟组）不在同一次调用：补扣款的代码、令牌缓存、候选、名额与时限都不受影响。
 */
export const PAYPAL_UNRECORDED_CRON = '30 5 * * *'

/** 本任务每个 PayPal 请求（含取令牌）的截止时间：fetch 层真实中止 */
export const PAYPAL_UNRECORDED_REQUEST_TIMEOUT_MS = 10_000
/** 本任务的令牌缓存键前缀：与补扣款等共用路径的令牌缓存分开 */
export const PAYPAL_UNRECORDED_CACHE_PREFIX = 'paypal-unrecorded-scan:'

/** 只读扫描专用 provider：同一配置，独立的令牌缓存键与带截止的 fetch，共用的请求与取令牌代码不改 */
export function createUnrecordedScanProviders(env: BillingEnv) {
  const timedFetch: typeof fetch = (input, init) =>
    fetch(input, { ...init, signal: AbortSignal.timeout(PAYPAL_UNRECORDED_REQUEST_TIMEOUT_MS) })
  return createPaymentRuntime(env.config, templateConfig.billing.providers, {
    cache: {
      get: (key) => env.cache.get(`${PAYPAL_UNRECORDED_CACHE_PREFIX}${key}`),
      put: (key, value, options) =>
        env.cache.put(`${PAYPAL_UNRECORDED_CACHE_PREFIX}${key}`, value, options),
    },
    db: env.db.business(),
    fetch: timedFetch,
  }).providers
}

/**
 * 本检查是否运行：计费开启且 PayPal 在 template.config 的付款方式里。两种部署入口（Cloudflare scheduled、
 * Node 调度注册）与下面的共享任务函数都用它判断，关闭时在取任务运行环境（数据库、支付配置）之前跳过。
 */
export function payPalUnrecordedScanEnabled(
  config: { billing: { enabled: boolean; providers: readonly string[] } } = templateConfig,
) {
  return config.billing.enabled && config.billing.providers.includes('paypal')
}

/** 查询或入队失败、预算用完都只记日志（未查完），正常结束、不抛错：不影响任何别的任务，未完成的下一次运行再查 */
export async function runPayPalUnrecordedScan(env: BillingEnv, now = new Date()) {
  // PayPal 关闭：不取数据库、不初始化支付配置、不写日志
  if (!payPalUnrecordedScanEnabled())
    return { checked: 0, alerted: 0, deferred: 0, incomplete: false, failures: [] }
  // 初始化（取数据库、构造扫描专用支付接口）失败也记为未查完并正常结束：日志写明哪一步、错误码与说明，
  // 缺的是哪项支付配置另见同时记下的 billing.runtime_invalid（只含变量名，不含值）
  let db: ReturnType<BillingEnv['db']['business']>
  let providers: ReturnType<typeof createUnrecordedScanProviders>
  let stage = 'database'
  try {
    db = env.db.business()
    stage = 'payment-providers'
    providers = createUnrecordedScanProviders(env)
  } catch (error) {
    log.warn('paypal_unrecorded_scan.incomplete', {
      stage,
      reason:
        stage === 'database'
          ? 'database unavailable'
          : 'payment configuration unavailable (see billing.runtime_invalid for the missing or invalid variables)',
      ...billingErrorDiagnostics(error),
    })
    return {
      checked: 0,
      alerted: 0,
      deferred: 0,
      incomplete: true,
      failures: [{ targetId: 'scan', stage: 'scan' as const, error: stage }],
    }
  }
  const result = await scanUnrecordedPayPalPayments(
    {
      db,
      providers,
      enabledProviders: templateConfig.billing.providers,
    },
    now,
    {
      // 入队失败必须抛错：不写已告警记录，下一次运行再试
      notify: async (notice) => {
        if (!env.eventsQueue) throw new Error('Events queue unavailable')
        await env.eventsQueue.send(withRequestId({ v: 1, operations: [notice] }))
      },
    },
  )
  // 查 PayPal 失败的订单每笔一条：只带本站 purchase id、阶段与 PayPal 的状态码，不带异常消息。
  // 阶段记为未知：令牌在共用请求层里随请求取得，不改共用层分不出是取令牌还是查订单。
  // 入队、记录与准备阶段出错只进下面的汇总
  for (const failure of result.failures) {
    if (failure.stage !== 'lookup') continue
    log.warn('paypal_unrecorded_scan.lookup_failed', {
      purchaseId: failure.targetId,
      stage: 'unknown',
      ...(failure.statusCode === undefined ? {} : { statusCode: failure.statusCode }),
    })
  }
  const incomplete = result.incomplete || result.failures.length > 0
  log[incomplete ? 'warn' : 'info'](
    incomplete ? 'paypal_unrecorded_scan.incomplete' : 'paypal_unrecorded_scan.done',
    {
      checked: result.checked,
      alerted: result.alerted,
      deferred: result.deferred,
      timedOut: result.incomplete,
      failures: result.failures.length,
    },
  )
  return result
}
