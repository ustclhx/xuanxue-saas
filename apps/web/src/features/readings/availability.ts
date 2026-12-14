import { type LanguageModelFactory, type TextModelEnv, textProviderConfigured } from '@xuanxue/ai'
import {
  type AiModel,
  aiModel,
  type Database,
  READING_KINDS,
  type ReadingKind,
  type SettingsContext,
  setting,
} from '@xuanxue/db'
import { and, eq, like, sql } from 'drizzle-orm'
import type { PricingReadingEntry } from '../marketing/pricing-data.ts'
import {
  type ReadingConfig,
  type ReadingSwitches,
  readingAvailable,
  readingConfig,
} from './config.ts'

/**
 * 详批是否对访客开放的唯一判定（结果页解锁卡、定价页、应用区计费页与 `POST /api/readings` 共用）。
 * 开放必须同时满足：运行时设置 `readings.<kind>.enabled` 打开（平台管理员可预览）、
 * 选定了模型且积分大于 0、`ai_model` 中该模型为启用的文本模型、部署配置能构造该模型的 Provider。
 * 任一条件不满足时，前台只说明「尚未开放」，不出售也不承诺可以解锁。
 */
export type ReadingBlocker =
  /** 未选定模型或积分为 0 */
  | 'not-configured'
  /** 运营开关关闭 */
  | 'switched-off'
  /** 选定的模型不存在、已停用或不是文本模型 */
  | 'model-missing'
  /** 缺 Provider 密钥 / Gateway，或当前目标未装配 AI 能力 */
  | 'provider-not-configured'

export interface ReadingAvailabilityInput {
  readonly config: ReadingSwitches
  readonly model: Pick<AiModel, 'provider' | 'providerModelId'> | null
  /** 未装配 AI 能力时为 null */
  readonly env: TextModelEnv | null
  readonly adminPreview?: boolean | undefined
  /** 测试注入的模型工厂；生产使用默认工厂 */
  readonly languageModelFactory?: LanguageModelFactory | undefined
}

export type ReadingAvailabilityResult =
  | { readonly available: true; readonly blocker: null }
  | { readonly available: false; readonly blocker: ReadingBlocker }

export function evaluateReadingAvailability(
  input: ReadingAvailabilityInput,
): ReadingAvailabilityResult {
  const { config } = input
  if (config.modelKey === '' || config.credits <= 0)
    return { available: false, blocker: 'not-configured' }
  if (!readingAvailable(config, { adminPreview: input.adminPreview }))
    return { available: false, blocker: 'switched-off' }
  if (!input.model) return { available: false, blocker: 'model-missing' }
  if (!input.env || !textProviderConfigured(input.model, input.env, input.languageModelFactory))
    return { available: false, blocker: 'provider-not-configured' }
  return { available: true, blocker: null }
}

export interface ReadingAvailabilityDeps {
  readonly settings: SettingsContext
  /** 读取 `ai_model`；公开页面用允许短暂陈旧的连接即可 */
  readonly db: Database
  readonly aiEnv: TextModelEnv | null
  readonly languageModelFactory?: LanguageModelFactory | undefined
}

export type ReadingAvailability = ReadingAvailabilityResult & {
  readonly config: ReadingConfig
  readonly model: AiModel | null
}

/** 读取设置与模型后判定；开关或模型未配置时不查询 `ai_model` */
export async function loadReadingAvailability(
  deps: ReadingAvailabilityDeps,
  kind: ReadingKind,
  options: { readonly adminPreview?: boolean | undefined } = {},
): Promise<ReadingAvailability> {
  const config = await readingConfig(deps.settings, kind)
  let model: AiModel | null = null
  if (readingAvailable(config, options)) {
    const [row] = await deps.db
      .select()
      .from(aiModel)
      .where(
        and(eq(aiModel.key, config.modelKey), eq(aiModel.kind, 'text'), eq(aiModel.enabled, true)),
      )
      .limit(1)
    model = row ?? null
  }
  const result = evaluateReadingAvailability({
    config,
    model,
    env: deps.aiEnv,
    adminPreview: options.adminPreview,
    languageModelFactory: deps.languageModelFactory,
  })
  return { ...result, config, model }
}

/**
 * 公开定价目录里的详批原始数据：与 loadReadingAvailability 读同样的设置与模型（不含平台管理员预览），
 * 由公开定价缓存在后台刷新时读取，访客请求不直接查库。设置与模型各一次查询（同一轮 Promise.all，
 * 数据库不可达时整体快速失败，不在超时后继续发查询）。
 */
export async function readReadingCatalog(db: Database): Promise<PricingReadingEntry[]> {
  const [rows, models] = await Promise.all([
    db
      // postgres.js 已解析 JSON，与 dbSettingStore 相同的读法
      .select({ key: setting.key, value: sql<unknown>`${setting.value}` })
      .from(setting)
      .where(like(setting.key, 'readings.%')),
    db
      .select({
        key: aiModel.key,
        provider: aiModel.provider,
        providerModelId: aiModel.providerModelId,
      })
      .from(aiModel)
      .where(and(eq(aiModel.kind, 'text'), eq(aiModel.enabled, true))),
  ])
  const values = new Map(rows.map((row) => [row.key, row.value]))
  return readingCatalogEntries({ store: { find: async (key) => values.get(key) } }, models)
}

/** 按已读出的设置与启用的文本模型整理各详批的目录项（不再查库） */
export async function readingCatalogEntries(
  settings: SettingsContext,
  models: readonly { key: string; provider: string; providerModelId: string }[],
): Promise<PricingReadingEntry[]> {
  return Promise.all(
    READING_KINDS.map(async (kind) => {
      const config = await readingConfig(settings, kind)
      const row = readingAvailable(config)
        ? models.find((model) => model.key === config.modelKey)
        : undefined
      return {
        kind,
        enabled: config.enabled,
        credits: config.credits,
        modelKey: config.modelKey,
        model: row ? { provider: row.provider, providerModelId: row.providerModelId } : null,
      }
    }),
  )
}

/** 用缓存的目录判定开放状态（与 loadReadingAvailability 同一判定）；目录里没有该详批时视为未开放 */
export function cachedReadingAvailability(
  entries: readonly PricingReadingEntry[] | undefined,
  kind: ReadingKind,
  env: TextModelEnv | null,
): { readonly available: boolean; readonly credits: number } {
  const entry = entries?.find((item) => item.kind === kind)
  if (!entry) return { available: false, credits: 0 }
  const result = evaluateReadingAvailability({ config: entry, model: entry.model, env })
  return { available: result.available, credits: entry.credits }
}

/**
 * 结果页「用这个结果问 AI」是否可用：至少一个启用的文本模型能构造 Provider。
 * 没有可用模型时入口隐藏，不再提示「每则消息按积分计费」。
 */
export async function textChatAvailable(db: Database, env: TextModelEnv | null): Promise<boolean> {
  if (!env) return false
  const models = await db
    .select({ provider: aiModel.provider, providerModelId: aiModel.providerModelId })
    .from(aiModel)
    .where(and(eq(aiModel.kind, 'text'), eq(aiModel.enabled, true)))
  return models.some((model) => textProviderConfigured(model, env))
}
