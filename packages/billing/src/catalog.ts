import { type Database, type Plan, type PlanPrice, plan, planPrice } from '@xuanxue/db'
import { DEFAULT_FREE_FEATURES } from '@xuanxue/entitlements'
import { newId } from '@xuanxue/shared'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { assertMinorAmount, type EnabledCurrency, providerSettlesIn } from './currency.ts'
import { creditPackId } from './paypal/metadata.ts'
import { type CatalogPrice, tablePrices } from './price-table.ts'
import {
  CatalogMappingConflictError,
  CatalogSyncStepError,
  type PaymentProvider,
  shownMapping,
} from './provider.ts'

// 价格编号的显示规则放在 provider.ts，与同步报错共用
export { shownMapping, UNRECOGNIZED_PRICE_ID } from './provider.ts'

/** 本地已切换、但部分被替换的旧价没能在支付平台上归档；重跑同步会补归档。消息只含固定文本和数量 */
export class CatalogArchiveIncompleteError extends Error {
  readonly count: number
  constructor(count: number) {
    super(
      `${count} replaced price(s) were not archived on the payment provider; local prices are already switched. Rerun the sync to retry archiving.`,
    )
    this.count = count
  }
}

/**
 * Template examples; sold plans take their multi-currency prices from the project price table
 * (`price-table.ts`). Model permissions are managed in the admin console.
 */
export const EXAMPLE_CATALOG = [
  {
    key: 'free',
    name: 'Free',
    type: 'subscription',
    credits: 0,
    creditExpiryDays: null,
    rollover: false,
    features: DEFAULT_FREE_FEATURES,
    sort: 0,
    active: true,
    prices: [],
  },
  {
    key: 'pro',
    name: 'Pro (template example)',
    type: 'subscription',
    credits: 1000,
    creditExpiryDays: null,
    rollover: false,
    features: {
      ...DEFAULT_FREE_FEATURES,
      models: [],
      maxConcurrentTasks: 10,
      storageGb: 50,
      watermark: false,
    },
    sort: 10,
    // 暂不销售订阅：停用且不再同步价格；重跑 seed 会把已有行置为停用，结账因 plan.active 被拒绝。
    active: false,
    prices: [],
  },
  {
    key: 'team',
    name: 'Team (template example)',
    type: 'subscription',
    credits: 5000,
    creditExpiryDays: null,
    rollover: false,
    features: {
      ...DEFAULT_FREE_FEATURES,
      models: [],
      maxConcurrentTasks: 30,
      maxSeats: 10,
      storageGb: 200,
      publicApi: true,
      priorityQueue: true,
      watermark: false,
    },
    sort: 20,
    // 同 pro：暂不销售订阅。
    active: false,
    prices: [],
  },
  // 平台管理员自测用内部套餐：不在售（active: false、无价格），仅作为 admin 个人空间的权益基线（packages/entitlements）。
  {
    key: 'staff',
    name: 'Staff (platform admin)',
    type: 'subscription',
    credits: 0,
    creditExpiryDays: null,
    rollover: false,
    features: {
      ...DEFAULT_FREE_FEATURES,
      models: ['*'],
      maxConcurrentTasks: 10,
      storageGb: 50,
      watermark: false,
    },
    sort: 1000,
    active: false,
    prices: [],
  },
  // 详批积分包（add-reading-monetization design 决策 4）。1 次详批 = 10 积分（2026-11-17「版本 A」）；
  // 2026-11-18「版本 B」金额不变、积分下调：入门包 50 积分（约 5 份）、超值包 150 积分（约 15 份）；key 保持 reading_single / reading_five（平台价格与历史订单引用），只改展示名。
  // 价格来自价目表，每个结算币种一行（localize-checkout-currency D1/D2）。
  {
    key: 'reading_single',
    name: 'Starter Pack',
    type: 'credit_pack',
    credits: 50,
    creditExpiryDays: 365,
    rollover: false,
    features: DEFAULT_FREE_FEATURES,
    sort: 0,
    active: true,
    prices: tablePrices('reading_single'),
  },
  {
    key: 'reading_five',
    name: 'Value Pack',
    type: 'credit_pack',
    credits: 150,
    creditExpiryDays: 365,
    rollover: false,
    features: DEFAULT_FREE_FEATURES,
    sort: 10,
    active: true,
    prices: tablePrices('reading_five'),
  },
  // 两档月付订阅（enable-subscriptions-daily-credits D1）：不复用模板示例 pro/team。只有月付价格，
  // 每期积分在周期末加宽限后过期、不结转；权益沿用免费档，模型授权由后台给予，激活前须覆盖免费档（D2）。
  // 放在积分包之后：同步按数组顺序进行，订阅模型检查不通过时积分包已同步完成、不受阻塞。
  // 2026-11-18「版本 B」：plus 每月 100 积分（约 10 份）、premium 每月 250 积分（约 25 份），金额不变。
  {
    key: 'plus',
    name: 'Plus',
    type: 'subscription',
    credits: 100,
    creditExpiryDays: null,
    rollover: false,
    features: DEFAULT_FREE_FEATURES,
    sort: 30,
    active: true,
    prices: tablePrices('plus'),
  },
  {
    key: 'premium',
    name: 'Premium',
    type: 'subscription',
    credits: 250,
    creditExpiryDays: null,
    rollover: false,
    features: DEFAULT_FREE_FEATURES,
    sort: 40,
    active: true,
    prices: tablePrices('premium'),
  },
] satisfies (Omit<typeof plan.$inferInsert, 'id'> & {
  prices: CatalogPrice[]
})[]

/** 写入任何数据或调用平台之前校验目录金额：TWD 必须是整元等币种约束 */
function assertCatalogAmounts() {
  for (const entry of EXAMPLE_CATALOG)
    for (const price of entry.prices as CatalogPrice[])
      assertMinorAmount(price.amount, price.currency)
}

/**
 * 订阅首发只经这些平台提供（enable-subscriptions-daily-credits D3）：PayPal 不建订阅价格行，
 * 结账因找不到该平台的价格返回 BILLING_PRICE_UNAVAILABLE，页面也就不显示 PayPal 的订阅选项。
 */
export const SUBSCRIPTION_PROVIDERS: readonly PlanPrice['provider'][] = ['stripe']

/** 该平台要建价格行的目录价格：PayPal 只建 USD（localize-checkout-currency 决策 2），且只建一次性价格 */
function providerPrices(prices: readonly CatalogPrice[], provider: PlanPrice['provider']) {
  return prices.filter(
    (price) =>
      providerSettlesIn(provider, price.currency) &&
      (price.interval === null || SUBSCRIPTION_PROVIDERS.includes(provider)),
  )
}

export interface SubscriptionModelGap {
  readonly key: string
  /** 免费档已授权、该订阅套餐缺少的模型 */
  readonly missing: readonly string[]
}

/** 套餐模型授权是否覆盖某个模型：`*` 表示全部 */
function grants(models: readonly string[], model: string) {
  return models.includes('*') || models.includes(model)
}

/**
 * 在售订阅套餐的模型授权必须覆盖免费档（D2）：权益取最高生效套餐，订阅套餐少授权会让用户订阅后反而失去模型。
 * 纯函数，供同步前断言与只读诊断共用；免费档缺失时没有比较基线，视为无缺口。
 */
export function subscriptionModelGaps(
  plans: readonly {
    readonly key: string
    readonly type: string
    readonly active: boolean
    readonly features: { readonly models: readonly string[] }
  }[],
): SubscriptionModelGap[] {
  const free = plans.find((row) => row.key === 'free')?.features.models ?? []
  return plans
    .filter((row) => row.type === 'subscription' && row.active && row.key !== 'free')
    .filter((row) =>
      EXAMPLE_CATALOG.some((entry) => entry.key === row.key && entry.prices.length > 0),
    )
    .map((row) => ({
      key: row.key,
      missing: free.filter((model) => !grants(row.features.models, model)),
    }))
}

/** 只读诊断：每个在售订阅套餐一行，列出是否覆盖免费档模型；不写库、不调用平台 */
export async function describeSubscriptionModels(db: Database): Promise<string[]> {
  const gaps = subscriptionModelGaps(
    await db.select().from(plan).where(eq(plan.type, 'subscription')),
  )
  return gaps.map(({ key, missing }) =>
    missing.length
      ? `Model grants: ${key} MISSING free models: ${missing.join(', ')}`
      : `Model grants: ${key} OK (covers free tier)`,
  )
}

function assertSubscriptionModels(plans: Parameters<typeof subscriptionModelGaps>[0], key: string) {
  const gap = subscriptionModelGaps(plans).find((row) => row.key === key)
  if (gap?.missing.length)
    throw new Error(
      `Subscription plan ${key} must be granted every free-tier model before activation (missing: ${gap.missing.join(', ')})`,
    )
}

const PROVIDERS = ['stripe', 'paypal'] as const
function tuple(
  planId: string,
  provider: PlanPrice['provider'],
  { interval, amount, currency }: CatalogPrice,
) {
  return and(
    eq(planPrice.planId, planId),
    eq(planPrice.provider, provider),
    interval === null ? isNull(planPrice.interval) : eq(planPrice.interval, interval),
    eq(planPrice.amount, amount),
    eq(planPrice.currency, currency satisfies EnabledCurrency),
  )
}

/**
 * 决定一笔已付款「按什么成交」的套餐条款。旧价停用后，调价前打开的付款页仍按旧价入账，积分等条款却读共享的套餐行；
 * 所以套餐一旦有同步过的价格，就只许改金额，改这些条款要新建套餐。
 */
const PLAN_TERMS = ['type', 'credits', 'creditExpiryDays', 'rollover'] as const

export class CatalogTermsChangedError extends Error {}

/** 目录里的条款与库里不同、且该套餐已有同步过的价格（在售或已停用）时，逐条列出问题；只含套餐键、字段名和数值 */
export async function catalogTermsProblems(
  db: Pick<Database, 'select'>,
  catalog: readonly (typeof EXAMPLE_CATALOG)[number][] = EXAMPLE_CATALOG,
): Promise<string[]> {
  const problems: string[] = []
  for (const example of catalog) {
    const [local] = await db.select().from(plan).where(eq(plan.key, example.key))
    if (!local) continue
    const changed = PLAN_TERMS.filter(
      (field) =>
        (local as Record<string, unknown>)[field] !== (example as Record<string, unknown>)[field],
    )
    if (!changed.length) continue
    const prices = await db.select().from(planPrice).where(eq(planPrice.planId, local.id))
    if (!prices.some((price) => !price.providerPriceId.startsWith('unsynced:'))) continue
    for (const field of changed)
      problems.push(
        `Plan ${example.key}: ${field} ${String((local as Record<string, unknown>)[field])} -> ${String((example as Record<string, unknown>)[field])}, but the plan already has synced prices. Repricing may only change amounts; to change credits, expiry, rollover or type, create a new plan.`,
      )
  }
  return problems
}

/** Database only: no provider construction, credentials, or network access. */
export async function seedCatalog(db: Database): Promise<void> {
  assertCatalogAmounts()
  await db.transaction(async (tx) => {
    const problems = await catalogTermsProblems(tx as unknown as Database)
    if (problems.length) throw new CatalogTermsChangedError(problems.join('\n'))
    for (const { prices, ...values } of EXAMPLE_CATALOG) {
      const [localPlan] = await tx
        .insert(plan)
        .values(values)
        .onConflictDoUpdate({
          target: plan.key,
          set: {
            ...values,
            // 重跑 seed 保留后台授权；在同一个 upsert 内合并，避免覆盖并发编辑。
            features: sql`excluded.features || jsonb_build_object('models', ${plan.features}->'models')`,
          },
        })
        .returning()
      if (!localPlan) throw new Error('Catalog plan upsert returned no row')
      // The upsert locks the plan until commit, serializing tuple creation across seed runs.
      for (const provider of PROVIDERS) {
        for (const price of providerPrices(prices, provider)) {
          const existing = await tx
            .select()
            .from(planPrice)
            .where(tuple(localPlan.id, provider, price))
          if (existing.length) continue
          const id = newId()
          await tx.insert(planPrice).values({
            id,
            planId: localPlan.id,
            provider,
            providerPriceId: `unsynced:${provider}:${id}`,
            interval: price.interval,
            amount: price.amount,
            currency: price.currency,
            active: false,
          })
        }
      }
    }
  })
}

/** Database-only activation: never constructs a provider or changes subscription prices. */
export async function activateCreditPackMappings(
  db: Database,
  provider: 'paypal',
  options: {
    /**
     * 仅供测试：只处理给定的积分包。并行运行的测试文件共用一个库，不限范围时会把别的用例造的
     * 积分包（带 PayPal 价格）一并停用、计入变更条数，并锁住它们直到本用例回滚。生产脚本
     * （activate-credit-packs）不传，此时查询与未加此选项前逐字相同。
     * 测试中的调用必须传入（scripts/check-cleanup-scope.mjs 检查）。
     */
    planIds?: readonly string[]
  } = {},
): Promise<number> {
  const { planIds } = options
  // drizzle 的 and() 忽略 undefined：不传 planIds 时查询文本与参数不变
  const scope = planIds ? (planIds.length ? inArray(plan.id, [...planIds]) : sql`false`) : undefined
  return db.transaction(async (tx) => {
    let changed = 0
    const packs = await tx
      .select()
      .from(plan)
      .where(and(eq(plan.type, 'credit_pack'), scope))
      .for('update')
    for (const pack of packs) {
      const example = EXAMPLE_CATALOG.find(
        (entry) => entry.type === 'credit_pack' && entry.key === pack.key,
      )
      const currentIds = new Set<string>()
      for (const intended of providerPrices(example?.prices ?? [], provider)) {
        const prices = await tx
          .select()
          .from(planPrice)
          .where(tuple(pack.id, provider, intended))
        if (prices.length !== 1)
          throw new Error(
            `Expected one seeded price for ${pack.key}/${provider}/${intended.currency}`,
          )
        const price = prices[0] as PlanPrice
        currentIds.add(price.id)
        const mapping = creditPackId(price.id)
        if (price.providerPriceId === mapping && price.active === pack.active) continue
        await tx
          .update(planPrice)
          .set({ providerPriceId: mapping, active: pack.active })
          .where(eq(planPrice.id, price.id))
        changed++
      }
      // 旧金额、币种或已移出目录的积分包保留映射，只停止售卖。
      const prices = await tx
        .select()
        .from(planPrice)
        .where(and(eq(planPrice.planId, pack.id), eq(planPrice.provider, provider)))
      for (const price of prices) {
        if (currentIds.has(price.id) || !price.active) continue
        await tx.update(planPrice).set({ active: false }).where(eq(planPrice.id, price.id))
        changed++
      }
    }
    return changed
  })
}

/**
 * Sync only current example tuples; obsolete immutable prices retain their historical mapping.
 *
 * 调价（目录金额变了）时，新价就绪后停用被它替换的旧价，避免新旧两个价格同时出售。顺序：
 * 1. 建或找回新价并核对（syncPlan）；
 * 2. 同一个本地事务里启用新价、停用旧价——提交前任何一步失败都停在原状（旧价照卖，新价不启用）；
 *    提交后站内只卖新价；调价前已打开、之后才付款的旧付款页照样入账，按旧价自带的套餐与积分成交；
 * 3. 提交成功后再停用远端旧价：Stripe 归档（archivePrice：先读远端状态，已归档就跳过；幂等键带上新价编号和本次运行编号），
 *    只停用、不删除、不改编号；没有归档接口的提供方（PayPal）按本地已停用的状态同步旧计划，由适配器停用计划
 *    （只挡新订阅，已有订阅照常续费）。远端停用失败只提示、不回滚本地，整次同步最后报错；重跑会再核对同一槽位的旧价并补上。
 * 已有订阅照旧按旧价续费（续费不要求价格启用）。
 * 槽位处理之后，同一套餐、同一平台下已移出目录的币种或周期的启用价格也只在本地停售（项目自有：多币种价格表）。
 */
export async function syncCatalog(
  db: Database,
  providers: readonly PaymentProvider[],
  // 远端价格已归档、本地却准备出售时的提示；默认打到标准错误
  warn: (message: string) => void = (message) => console.warn(message),
): Promise<number> {
  assertCatalogAmounts()
  let synced = 0
  // 免费档本身也是 subscription 类型，同一查询即可取到比较基线
  const plans = await db.select().from(plan).where(eq(plan.type, 'subscription'))
  // 本次运行编号：归档请求的幂等键带上它，回滚后再次调价或上次被缓存成失败的请求不会拿到旧响应
  const runId = newId()
  const archiveFailures: string[] = []
  let switched = 0
  // 套餐条款被改过（绕过 seed 直接改库，或目录改了还没 seed）时不同步：旧价成交的含义会跟着变
  const termProblems = await catalogTermsProblems(db)
  if (termProblems.length) throw new CatalogTermsChangedError(termProblems.join('\n'))
  for (const provider of providers) {
    for (const example of EXAMPLE_CATALOG) {
      if (!example.prices.length) continue // Free has no remote price or checkout.
      const [localPlan] = await db.select().from(plan).where(eq(plan.key, example.key))
      if (!localPlan) throw new Error(`Seed catalog before syncing ${example.key}`)
      // 激活订阅价格前检查模型授权，在任何远程调用之前失败
      if (localPlan.type === 'subscription' && providerPrices(example.prices, provider.id).length)
        assertSubscriptionModels(plans, example.key)
      const currentIds = new Set<string>()
      // 目录里仍有价格的槽位（周期 + 币种）：同槽位的旧价由上面的调价切换处理（新价不可售时旧价照卖）
      const slotKey = (interval: string | null, currency: string) => `${interval ?? ''}|${currency}`
      const currentSlots = new Set(
        providerPrices(example.prices, provider.id).map((p) => slotKey(p.interval, p.currency)),
      )
      for (const intended of providerPrices(example.prices, provider.id)) {
        const prices = await db
          .select()
          .from(planPrice)
          .where(tuple(localPlan.id, provider.id, intended))
        if (prices.length !== 1)
          throw new Error(
            `Expected one seeded price for ${example.key}/${provider.id}/${intended.currency}`,
          )
        const price = prices[0] as PlanPrice
        currentIds.add(price.id)
        const existingId = price.providerPriceId.startsWith('unsynced:')
          ? undefined
          : price.providerPriceId
        // Remote I/O is deliberately outside a database transaction. Desired activation is
        // separate from local readiness: placeholders must remain inactive on failure.
        const remote = await provider
          .syncPlan({
            plan: localPlan as Plan,
            price: { ...price, active: true },
            ...(existingId ? { providerPriceId: existingId } : {}),
            idempotencyKey: `catalog:${provider.id}:${price.id}`,
          })
          .catch((error: unknown) => {
            // 候选冲突和某一步请求失败都补上目录项，方便执行人对照
            if (
              error instanceof CatalogMappingConflictError ||
              error instanceof CatalogSyncStepError
            )
              error.catalogItem = `${example.key} ${intended.interval ?? 'one-time'} ${intended.amount}`
            throw error
          })
        if (!remote.providerPriceId || remote.providerPriceId.startsWith('unsynced:'))
          throw new Error('Provider returned an invalid catalog mapping')
        if (existingId && remote.providerPriceId !== existingId)
          throw new Error('Provider changed an immutable catalog mapping')
        // 只有远端仍可售且套餐启用才启用本地价格；Stripe 已归档的价格保留原 Price ID，本地保持停用
        const sellable = localPlan.active && remote.active !== false
        if (localPlan.active && remote.active === false)
          warn(
            `${provider.id} price ${shownMapping(remote.providerPriceId)} for ${example.key} is archived on the provider; local price stays inactive. Reactivate it in the provider dashboard (or replace the catalog price) before selling.`,
          )
        // 同槽位（同套餐、同提供方、同周期、同币种）里不是这条的其他价格；只有新价可售时才处理
        const others = sellable
          ? (
              await db
                .select()
                .from(planPrice)
                .where(
                  and(
                    eq(planPrice.planId, localPlan.id),
                    eq(planPrice.provider, provider.id),
                    intended.interval === null
                      ? isNull(planPrice.interval)
                      : eq(planPrice.interval, intended.interval),
                    eq(planPrice.currency, price.currency),
                  ),
                )
            ).filter((old) => old.id !== price.id)
          : []
        // 仍在出售的旧价要在本地停用；已停用的旧价也再核对一次远端（上次归档失败或被中断时补归档）
        const selling = others.filter((old) => old.active)
        if (
          price.providerPriceId !== remote.providerPriceId ||
          price.active !== sellable ||
          selling.length
        ) {
          // 同一个本地事务里启用新价、停用旧价：任何一步失败整体回滚，旧价仍在出售
          await db.transaction(async (tx) => {
            const updated = await tx
              .update(planPrice)
              .set({ providerPriceId: remote.providerPriceId, active: sellable })
              .where(
                and(
                  eq(planPrice.id, price.id),
                  eq(planPrice.providerPriceId, price.providerPriceId),
                ),
              )
              .returning()
            if (!updated.length) {
              const [current] = await tx.select().from(planPrice).where(eq(planPrice.id, price.id))
              if (current?.providerPriceId !== remote.providerPriceId)
                throw new Error('Concurrent catalog mapping changed')
            }
            for (const old of selling)
              await tx
                .update(planPrice)
                .set({ active: false })
                .where(and(eq(planPrice.id, old.id), eq(planPrice.active, true)))
                .returning()
          })
          if (selling.length) switched++
        }
        // 本地已提交：再处理远端旧价
        for (const old of others) {
          if (old.providerPriceId.startsWith('unsynced:')) continue // 没有远端对象
          const idempotencyKey = `catalog:archive:${provider.id}:${old.id}:${price.id}:${runId}`
          try {
            if (provider.archivePrice)
              await provider.archivePrice({ providerPriceId: old.providerPriceId, idempotencyKey })
            else if (old.interval !== null)
              // 没有归档接口的提供方（PayPal）：按本地已停用的状态同步旧计划，适配器读远端状态后停用计划；
              // 停用计划只挡新订阅，已有订阅照常续费。一次性积分包在 PayPal 上没有远端计划。
              await provider.syncPlan({
                plan: localPlan as Plan,
                price: { ...old, active: false },
                providerPriceId: old.providerPriceId,
                idempotencyKey,
              })
          } catch {
            archiveFailures.push(
              `${provider.id} ${example.key} ${shownMapping(old.providerPriceId)}`,
            )
            warn(
              `Could not deactivate the replaced ${provider.id} price ${shownMapping(old.providerPriceId)} for ${example.key} on the provider. The site already sells only the new price; rerun the sync to retry, or deactivate it in the ${provider.id} dashboard (existing subscriptions keep renewing).`,
            )
          }
        }
        synced++
      }
      // 项目自有（多币种价格表）：同一套餐、同一平台下已移出目录的币种或周期的启用价格只在本地停售
      const stale = await db
        .select()
        .from(planPrice)
        .where(and(eq(planPrice.planId, localPlan.id), eq(planPrice.provider, provider.id)))
      for (const price of stale) {
        if (currentIds.has(price.id) || !price.active) continue
        if (currentSlots.has(slotKey(price.interval, price.currency))) continue
        await db
          .update(planPrice)
          .set({ active: false })
          .where(eq(planPrice.id, price.id))
          .returning()
      }
    }
  }
  if (switched)
    warn(
      'Prices switched. Checkout always reads live prices. Public pricing pages update within about 1 hour only while the database is reachable and requests keep arriving; pages already open refresh hourly or on reload; redeploying an existing build does not rebuild the first-paint snapshot (a new web build does).',
    )
  if (archiveFailures.length) throw new CatalogArchiveIncompleteError(archiveFailures.length)
  return synced
}
