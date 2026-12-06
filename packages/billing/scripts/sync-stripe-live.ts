#!/usr/bin/env -S node --experimental-strip-types
import { createDb, plan, planPrice } from '@xuanxue/db'
import { redactConsoleOutput } from '@xuanxue/shared'
import { and, eq, inArray } from 'drizzle-orm'
import { isMain } from '../../../scripts/lib/is-main.mjs'
import { describeSubscriptionModels, EXAMPLE_CATALOG, syncCatalog } from '../src/catalog.ts'
import { CatalogMappingConflictError } from '../src/provider.ts'
import { createStripeProvider } from '../src/stripe/adapter.ts'
import { activationDatabaseUrl } from './activate-credit-packs.ts'

/**
 * 生产 Stripe 价格映射：在 live 账户按目录创建积分包（一次性）与订阅（月付）Product / Price 并写回 plan_price，
 * 同时补齐东方站各语言的本地化积分包 Product / Price（不写库，见 src/stripe/localized.ts）。
 * TWD / KRW 价格行（localize-checkout-currency）各对应一个独立 Price，分别挂在 zh-Hant / ko 本地化商品上。
 * 订阅只允许月付价格（enable-subscriptions-daily-credits D9）；激活前在售订阅的模型授权必须覆盖免费档，
 * 演练输出逐档诊断，写入时不满足即在调用 Stripe 前失败（catalog.ts）。
 * 只读显式注入的进程环境；未设置 BILLING_SYNC_CONFIRM=stripe-live 时只列出现状，不调用 Stripe、
 * 不写库，因此演练不需要 Stripe 密钥（可用只读库连接）；写入时才要求 live 密钥。
 * 重跑幂等（移植模板 #635）：已映射的价格按原 Price ID 核对，不改指向；本地还是占位时先按查找键
 * `xuanxue_plan_price_<plan_price.id>`、再按商品与本地标识找回 Stripe 上已建的价格（在售与已归档都查、逐页查完），
 * 幂等记录过期也不会多建；多个候选时停下并打印目录项、候选与手动选定的步骤。Stripe 上已归档的价格不会被重新标为可售。
 * 标准输出与错误输出统一遮挡连接信息（@xuanxue/shared 的 redactConsoleOutput）。
 */
export function liveSyncConfig(env: NodeJS.ProcessEnv = process.env) {
  const apply = env.BILLING_SYNC_CONFIRM === 'stripe-live'
  const secretKey = env.STRIPE_SECRET_KEY
  if (apply && (!secretKey || !/^(sk|rk)_live_/.test(secretKey)))
    throw new Error('Explicit Stripe live credentials are required')
  // 订阅只卖月付：目录出现年付或其他周期的订阅价格时拒绝，避免未经评审的周期进入 live
  if (
    EXAMPLE_CATALOG.some(
      (entry) =>
        entry.type === 'subscription' &&
        entry.prices.some((price: { interval: string | null }) => price.interval !== 'month'),
    )
  )
    throw new Error('Live sync only supports credit pack and monthly subscription prices')
  const connectionString = activationDatabaseUrl({
    ...env,
    BILLING_ACTIVATE_CONFIRM: env.BILLING_SYNC_DATABASE_CONFIRM,
  })
  return apply
    ? { apply: true as const, secretKey: secretKey as string, connectionString }
    : { apply: false as const, connectionString }
}

export interface LiveSyncRow {
  key: string
  currency: string
  amount: number
  mapping: string
  /** 订阅周期；积分包为 null（缺省视为积分包） */
  interval?: string | null
}

const TARGET: Record<string, string> = {
  USD: 'canonical product + zh-Hant/zh-Hans/ko/ja localized USD variants',
  TWD: 'zh-Hant localized product',
  KRW: 'ko localized product',
  JPY: 'ja localized product',
}

/** USD 订阅只建规范价格：续费与换档按 plan_price 的平台价格 ID 对账，不建 lookup_key 变体 */
function target(row: LiveSyncRow) {
  if (row.interval && row.currency === 'USD') return 'canonical product'
  return TARGET[row.currency] ?? 'unsupported currency'
}

const label = (row: LiveSyncRow) =>
  `${row.key} ${row.currency} ${row.amount}${row.interval ? ` /${row.interval}` : ''}`

const tupleKey = (row: Pick<LiveSyncRow, 'key' | 'currency' | 'amount' | 'interval'>) =>
  `${row.key}|${row.currency}|${row.amount}|${row.interval ?? ''}`

/** 当前目录中的价格元组；写入（syncCatalog）只遍历这些元组 */
export function catalogTuples(): Set<string> {
  return new Set(
    EXAMPLE_CATALOG.flatMap((entry) =>
      entry.prices.map((price) =>
        tupleKey({
          key: entry.key,
          currency: price.currency,
          amount: price.amount,
          interval: price.interval,
        }),
      ),
    ),
  )
}

/** 只原样打印 Stripe Price ID 格式的编号；误填的其他内容（例如连接串）换成占位，不经过遮挡也不外露 */
export function printableMapping(mapping: string): string {
  return /^price_[A-Za-z0-9]{1,100}$/.test(mapping) ? mapping : '(unrecognized id)'
}

/**
 * 现状清单与演练要创建的价格；只用数据库数据，不调用 Stripe。
 * 传入 catalog 时，目录外的未映射占位（历史 seed 留下的旧金额）单独标注且不计入新增，
 * 与写入实际创建的范围一致（2026-11-18 演练把 USD 99/399 旧占位算进新增，造成误判）。
 */
export function describeLiveSync(
  rows: readonly LiveSyncRow[],
  catalog?: ReadonlySet<string>,
): string[] {
  const unsynced = (row: LiveSyncRow) => row.mapping.startsWith('unsynced:')
  const inCatalog = (row: LiveSyncRow) => !catalog || catalog.has(tupleKey(row))
  const pending = rows.filter((row) => unsynced(row) && inCatalog(row))
  const status = (row: LiveSyncRow) =>
    !unsynced(row)
      ? printableMapping(row.mapping)
      : inCatalog(row)
        ? 'unsynced'
        : 'unsynced (not in catalog, ignored)'
  return [
    ...rows.map((row) => `${label(row)} ${status(row)}`),
    `Would create ${pending.length} live Stripe prices:`,
    ...pending.map((row) => `  + ${label(row)} on ${target(row)}`),
  ]
}

async function run(config: ReturnType<typeof liveSyncConfig>) {
  const { connectionString } = config
  const db = createDb({ connectionString })
  try {
    const rows = await db
      .select({
        key: plan.key,
        currency: planPrice.currency,
        amount: planPrice.amount,
        mapping: planPrice.providerPriceId,
        interval: planPrice.interval,
      })
      .from(planPrice)
      .innerJoin(plan, eq(plan.id, planPrice.planId))
      .where(
        and(
          eq(planPrice.provider, 'stripe'),
          inArray(
            plan.key,
            EXAMPLE_CATALOG.filter((entry) => entry.prices.length > 0).map((entry) => entry.key),
          ),
        ),
      )
      .orderBy(plan.key, planPrice.currency)
    for (const line of describeLiveSync(rows, catalogTuples())) console.log(line)
    // 只读诊断：订阅激活前模型授权须覆盖免费档（D2），不满足时写入会在调用 Stripe 前失败
    for (const line of await describeSubscriptionModels(db)) console.log(line)
    if (!config.apply) {
      console.log('Dry run: set BILLING_SYNC_CONFIRM=stripe-live to create live mappings.')
      return
    }
    const stripe = createStripeProvider({
      secretKey: config.secretKey,
      webhookSecret: '',
      expectedMode: 'live',
    })
    console.log(
      `Synced ${await syncCatalog(db, [stripe])} live Stripe price mappings (credit packs with localized variants, monthly subscriptions).`,
    )
  } finally {
    await db.$client.end()
  }
}

/** 只含固定文本的错误：目录候选冲突打印处理提示（只含经校验的对象编号）；其他驱动与 Stripe 错误只打印固定文本 */
export function failureLines(error: unknown): string[] {
  if (error instanceof CatalogMappingConflictError) return error.instructions()
  return ['Live Stripe sync failed']
}

if (isMain(import.meta.url)) {
  // 所有标准输出与错误输出都过一道连接信息遮挡；未捕获错误也只打印固定文本
  redactConsoleOutput()
  const unexpected = () => {
    console.error('Live Stripe sync failed (unexpected error)')
    process.exit(1)
  }
  process.on('uncaughtException', unexpected)
  process.on('unhandledRejection', unexpected)
  let config: ReturnType<typeof liveSyncConfig>
  try {
    // 校验错误只包含固定文本；驱动与 Stripe 错误可能含连接信息或请求细节，不直接打印。
    config = liveSyncConfig()
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Invalid live sync configuration')
    process.exit(1)
  }
  try {
    await run(config)
  } catch (error) {
    for (const line of failureLines(error)) console.error(line)
    process.exitCode = 1
  }
}
