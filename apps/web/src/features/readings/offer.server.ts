import { getRequest } from '@tanstack/react-start/server'
import type { FreshSession } from '@xuanxue/auth'
import { createPaymentRuntime } from '@xuanxue/billing'
import { getCreditBalance } from '@xuanxue/credits'
import { scoped, subscription } from '@xuanxue/db'
import { AppError } from '@xuanxue/shared'
import { log } from '@xuanxue/shared/log'
import { inArray, sql } from 'drizzle-orm'
import { getWebRuntime } from '../../server/runtime.ts'
import { templateConfig } from '../../server/template-config.ts'
import { resolveDefaultWorkspace } from '../../server/workspace-context.ts'
import { customerCatalog } from '../billing/customer-data.ts'
import { type SignupBonusReason, signupBonusState } from '../billing/signup-eligibility.ts'
import { checkDailyWithin, settleRecentSignIn } from '../billing/signup-settle.server.ts'
import { readRequestSession } from '../i18n/session.server.ts'
import { displayPrices } from '../marketing/pricing-data.ts'
import { loadReadingAvailability, textChatAvailable } from './availability.ts'
import { readingDefinition, readingEvalPassed, resolveReadingDefinition } from './catalog.ts'
import { publicAvailabilityDeps } from './public-deps.server.ts'
import type { ReadingOffer, ReadingPack, ReadingPlan } from './readings.functions.ts'
import { SAMPLES_APPROVED } from './samples.ts'
import { freeSignupBonus } from './signup-offer.ts'
import { viewerIsPlatformAdmin } from './viewer-admin.server.ts'

export const UNAVAILABLE_OFFER: ReadingOffer = {
  available: false,
  comingSoon: false,
  chatAvailable: false,
  credits: 0,
  freeBonus: 0,
  sections: [],
  sample: '',
  packs: [],
  plans: [],
  viewer: null,
}

/** 原因只是说明：读取失败时不显示，不影响报价 */
async function missedSignupBonus(
  db: ReturnType<typeof getWebRuntime>['db'],
  userId: string,
): Promise<SignupBonusReason | null> {
  try {
    return (await signupBonusState(db, userId)).reason
  } catch (error) {
    log.warn('readings.signup_bonus_reason_failed', { error })
    return null
  }
}

/**
 * 已校验会话后组装解锁卡上的个人空间余额与每日积分；由 `getReadingOffer`（公开首屏可降级）与
 * `checkReadingOffer`（已登录点击解锁前强校验）共用。
 */
async function viewerFromSession(
  session: FreshSession,
  credits: number,
  wantReason: boolean,
): Promise<ReadingOffer['viewer']> {
  const { db, site, cache, background } = getWebRuntime()
  const { user } = session
  // 登录后回到结果页：注册赠送在登录响应之后发，先等到账再读余额，解锁卡不会误报积分不够
  const signIn = await settleRecentSignIn({ db, cache, background, fresh: session })
  const resolved = await resolveDefaultWorkspace(db, user, null, site)
  if (!resolved) return null
  // 「版本 B」登录后多回到公开结果页而不进 App 区：已登录访客在解锁卡也检查当天每日积分，
  // 与 App 区同一路径（KV 防重复检查、事务按「邮箱 + 日期」幂等、要求已验证邮箱）；匿名访客不触发。
  // 先领取再读余额，解锁卡显示的余额已包含当天积分。
  const { arrival } = await checkDailyWithin(signIn, background, {
    db,
    cache,
    user: session.user,
    session: session.session,
    enabled: templateConfig.credits.enabled && templateConfig.credits.dailyEnabled,
  })
  const [balance, renewing] = await Promise.all([
    getCreditBalance(db, resolved.workspace.id),
    scoped(db, resolved.workspace.id).select(subscription, {
      fields: { id: subscription.id },
      where: sql`${inArray(subscription.status, ['trialing', 'active', 'past_due', 'paused'])}
        and ${subscription.cancelAtPeriodEnd} = false`,
    }),
  ])
  const creditsPending = arrival === 'pending'
  return {
    userId: user.id,
    slug: resolved.workspace.slug,
    balance: balance.available,
    creditsPending,
    subscribed: renewing.length > 0,
    signupBonusReason:
      wantReason && !creditsPending && balance.available < credits && freeSignupBonus(credits) > 0
        ? await missedSignupBonus(db, session.user.id)
        : null,
  }
}

/**
 * 公开报价请求用：读取可选会话，401/403 降级为未登录（null），不影响公开结果页。
 */
async function optionalViewer(
  credits: number,
  wantReason: boolean,
): Promise<ReadingOffer['viewer']> {
  const { db, auth } = getWebRuntime()
  let session: FreshSession
  try {
    session = await readRequestSession({ auth, db, headers: getRequest().headers })
  } catch (error) {
    if (error instanceof AppError && (error.status === 401 || error.status === 403)) return null
    throw error
  }
  return viewerFromSession(session, credits, wantReason)
}

/**
 * 积分包与月付订阅：每个可用付款方式下按界面语言选出的可购买价格（与结账同一选价规则，见 pricing-data.ts），
 * 按积分从少到多。订阅只有有订阅价格的平台才会出现（PayPal 没有订阅价格行，design D3）。
 */
async function readingPurchases(
  locale: string,
): Promise<{ packs: ReadingPack[]; plans: ReadingPlan[] }> {
  const runtime = getWebRuntime()
  const payments = createPaymentRuntime(runtime.config, templateConfig.billing.providers, {
    cache: runtime.cache,
    db: runtime.db,
  })
  const catalog = await customerCatalog(runtime.db, payments.readiness)
  // 每个可用付款方式各一项，按积分数、再按 template.config 的付款方式顺序排列，解锁卡据此提供切换
  const order: readonly string[] = templateConfig.billing.providers
  const offers = (type: 'credit_pack' | 'subscription') => {
    const interval = type === 'subscription' ? 'month' : null
    const available = catalog.prices.filter((item) => item.available && item.interval === interval)
    return catalog.plans
      .filter((plan) => plan.type === type && plan.credits > 0)
      .flatMap((plan) =>
        order.flatMap((provider) =>
          displayPrices(
            available.filter((item) => item.planId === plan.id),
            locale,
            provider,
          ).map((price) => ({
            key: plan.key,
            name: plan.name,
            planPriceId: price.id,
            provider: price.provider,
            credits: plan.credits,
            amount: price.amount,
            currency: price.currency,
          })),
        ),
      )
      .sort(
        (a, b) => a.credits - b.credits || order.indexOf(a.provider) - order.indexOf(b.provider),
      )
  }
  return {
    packs: offers('credit_pack').map(({ key: _key, name: _name, ...pack }) => pack),
    plans: offers('subscription'),
  }
}

export async function loadReadingOffer(
  input: {
    readonly kind: string
    readonly locale: string
    readonly bonusReason?: boolean | undefined
  },
  options: { readonly session: FreshSession | 'optional' | null; readonly adminPreview?: boolean },
): Promise<ReadingOffer> {
  if (!templateConfig.billing.enabled || !templateConfig.ai.text.enabled) return UNAVAILABLE_OFFER
  const definition = readingDefinition(input.kind, input.locale)
  if (!definition) return UNAVAILABLE_OFFER
  const deps = publicAvailabilityDeps()
  const adminPreview =
    options.adminPreview ?? (options.session === null ? false : await viewerIsPlatformAdmin())
  // 评测门槛（add-locales-eu-ja D-10）：未通过评测的「类型 × 语言」不显示解锁卡；平台管理员可预览（staging 验收）
  if (!adminPreview && !readingEvalPassed(definition.kind, input.locale)) return UNAVAILABLE_OFFER
  const [status, chatAvailable] = await Promise.all([
    loadReadingAvailability(deps, definition.kind, { adminPreview }),
    textChatAvailable(deps.db, deps.aiEnv),
  ])
  if (!status.available) return { ...UNAVAILABLE_OFFER, comingSoon: true, chatAvailable }
  const [{ packs, plans }, viewer] = await Promise.all([
    readingPurchases(input.locale),
    options.session === null
      ? Promise.resolve(null)
      : options.session === 'optional'
        ? optionalViewer(status.config.credits, input.bonusReason === true)
        : viewerFromSession(options.session, status.config.credits, input.bonusReason === true),
  ])
  return {
    available: true,
    comingSoon: false,
    chatAvailable,
    credits: status.config.credits,
    freeBonus: freeSignupBonus(status.config.credits),
    // 章节目录随运行时设置选定的提示词版本变化
    sections: (
      resolveReadingDefinition(definition.kind, input.locale, status.config.promptVersion) ??
      definition
    ).prompt.sections,
    // 样例段落经使用者审定（D11）前不渲染
    sample: SAMPLES_APPROVED ? definition.sample : '',
    packs,
    // 已有续费中的订阅时换档走账单页（模板换档与币种约束），解锁卡只提供积分包
    plans: viewer?.subscribed ? [] : plans,
    viewer,
  }
}
