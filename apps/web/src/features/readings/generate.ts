import { messageText, textModelConfig } from '@xuanxue/ai'
import { requireFreshSession } from '@xuanxue/auth'
import { type EmailTransport, SITE_IDS, type SiteId, siteBrandName } from '@xuanxue/config'
import {
  type AiModel,
  aiMessage,
  type Database,
  type Reading,
  reading,
  type SettingsContext,
  scoped,
} from '@xuanxue/db'
import { EMAIL_QUEUE_MESSAGE_VERSION, type EmailQueueMessage } from '@xuanxue/email/queue'
import { getEntitlements } from '@xuanxue/entitlements'
import { type Capability, type QueueProducer, requireCapability } from '@xuanxue/platform'
import { AppError, toErrorResponse } from '@xuanxue/shared'
import { getLogContext, log, setLogContext } from '@xuanxue/shared/log'
import { and, desc, eq, gt, inArray, type SQL, sql } from 'drizzle-orm'
import { z } from 'zod'
import { assertRequestAccountUser } from '../../server/account-user-header.ts'
import { templateConfig } from '../../server/template-config.ts'
import { resolveDefaultWorkspace } from '../../server/workspace-context.ts'
import { isPlatformAdmin } from '../admin/guard.ts'
import { startWorkspaceChat, type WorkspaceChatDeps } from '../ai/chat.ts'
import { withEntryLocale } from '../i18n/entry-locale.ts'
import { siteOrigin } from '../site/site.ts'
import {
  ANNUAL_MONTHS_SECTION_INDEX,
  ANNUAL_WEST_MONTHS_SECTION_INDEX,
  annualMonthPairs,
  annualMonthStructure,
  annualMonthStructurePassed,
  westMonthPairs,
  westMonthStructure,
} from './annual-months.ts'
import { ANNUAL_EAST_KIND } from './annual-report.ts'
import { type AnnualTextData, annualTextIssues } from './annual-text.ts'
import { ANNUAL_WEST_KIND } from './annual-west-data.ts'
import { type WestTextData, westTextIssues } from './annual-west-text.ts'
import { loadReadingAvailability } from './availability.ts'
import {
  ensureHealthNotice,
  missingSections,
  type ReadingDefinition,
  type RecomputedReading,
  readingDefinition,
  readingEvalPassed,
  readingInputHash,
  readingMessages,
  resolveReadingDefinition,
  withDisclaimer,
} from './catalog.ts'
import { checkCompliance } from './compliance.ts'
import {
  deliveredReadingText,
  type GuardReport,
  guardApplies,
  guardChanged,
  readingGuardYears,
} from './guard.ts'
import { toTraditional } from './hant.ts'
import { readingSite } from './release.ts'
import { EMAIL_DELIVERY_HEADER, type EmailDelivery } from './stream.ts'
import { readingTitle } from './title.ts'

/**
 * `POST /api/readings`（add-reading-monetization design 决策 2，specs/paid-readings「计费」）：
 * 会话 → 校验与服务端复算 → 10 分钟幂等 → 复用文本对话管线（定价快照为按次固定积分）。
 * 预扣、流式生成、检查点、完成结算 / 无可见输出释放、超时兜底都由 `startWorkspaceChat` 与
 * apps/jobs 的 `ai_message` 兜底处理器完成，这里不直接写积分。
 * 生成结束后做章节与合规检查，保存报告并投递报告邮件。
 */

/** 同一用户、类型与输入在该时间内视为同一请求 */
export const READING_IDEMPOTENCY_MS = 10 * 60_000
/** 单份报告的输出上限；模型自身上限更低时取模型上限。6000 时韩语사주详批曾截断缺章（5.1 抽检） */
export const READING_MAX_OUTPUT_TOKENS = 12000

export interface ReadingDeps
  extends Omit<WorkspaceChatDeps, 'faultAccess' | 'entitlements' | 'textConfig'> {
  readonly auth: Parameters<typeof requireFreshSession>[0]['auth']
  /** 运行时设置（生产经 KV 缓存） */
  readonly settings: SettingsContext
  readonly emailQueue: Capability<Pick<QueueProducer<EmailQueueMessage>, 'send'>>
  /** apps/jobs 消费邮件队列时使用的发信通道（web 侧同名变量），缺省视为 `log` */
  readonly emailTransport?: EmailTransport
  readonly now?: () => Date
}

/**
 * 报告邮件是否会交给真实发信通道（product-improve-ai-content design 决策 1）：
 * `log` 通道只记日志、不发信，此时前台只能说「已保存」。邮件本身照常投递到队列
 * （log 通道下记录收件人便于排查），这里只决定前台是否提及邮件。
 */
export function readingEmailDelivery(options: {
  readonly transport: EmailTransport | undefined
  readonly queueAvailable: boolean
  readonly email: string | null | undefined
  readonly emailVerified: boolean
}): EmailDelivery {
  if ((options.transport ?? 'log') === 'log' || !options.queueAvailable) return 'none'
  // 未验证的邮箱可能填错，不向访客承诺「已寄到信箱」
  return options.email && options.emailVerified ? 'queued' : 'none'
}

const requestSchema = z.object({
  kind: z.string().min(1).max(64),
  /** 原始输入；未声明的字段（如客户端计算的命盘）在复算时丢弃 */
  input: z.unknown(),
  locale: z.string().min(2).max(35),
  site: z.enum(SITE_IDS),
})

/** 已有报告时的响应体；新报告返回 UI message 流，报告 id 在 `x-reading-id` 响应头 */
export interface ExistingReadingResponse {
  readonly reading: { readonly id: string; readonly status: Reading['status'] }
}

export async function handleReadingRequest(request: Request, deps: ReadingDeps): Promise<Response> {
  try {
    return await startReading(request, deps)
  } catch (error) {
    if (!(error instanceof AppError) || error.status >= 500)
      log.error('readings.start_failed', { error })
    const { status, body } = toErrorResponse(error)
    return Response.json(body, { status })
  }
}

const notFound = () => new AppError('NOT_FOUND', 'Not found', { status: 404 })

async function startReading(request: Request, deps: ReadingDeps): Promise<Response> {
  const { db } = deps
  const { user } = await requireFreshSession({ auth: deps.auth, db, headers: request.headers })
  assertRequestAccountUser(request, user.id)
  const parsed = requestSchema.safeParse(await request.json().catch(() => undefined))
  if (!parsed.success) throw new AppError('INVALID_REQUEST', 'Invalid reading request')
  const body = parsed.data
  if (!readingDefinition(body.kind)) throw notFound()
  const base = readingDefinition(body.kind, body.locale)
  // 站点按「类型 × 语言」判定（东方站英文与西方站共用 `en`，不能按语言推断站点，见 release.ts）
  if (!base || readingSite(body.kind, body.locale) !== body.site)
    throw new AppError('INVALID_REQUEST', 'Unsupported reading locale')
  // 未通过评测门槛的「类型 × 语言」与解锁卡同一判定（catalog.ts READING_EVAL_PENDING），平台管理员可预览
  if (!readingEvalPassed(base.kind, body.locale) && !isPlatformAdmin(user.role)) throw notFound()
  // 与结果页、定价页同一判定（availability.ts）；业务写入前读取，模型行用业务连接以免读到陈旧状态
  const status = await loadReadingAvailability(
    {
      settings: deps.settings,
      db,
      aiEnv: deps.env,
      languageModelFactory: deps.languageModelFactory,
    },
    base.kind,
    { adminPreview: isPlatformAdmin(user.role) },
  )
  if (status.blocker === 'not-configured' || status.blocker === 'switched-off') throw notFound()
  if (!status.available || !status.model)
    throw new AppError('READING_UNAVAILABLE', 'Reading model is not available', { status: 503 })
  const { config, model } = status
  // 提示词版本由运行时设置选择（readings-prompt-v4-yearly 决策 4）；报告记录所用版本，收尾按记录版本进行
  const definition = resolveReadingDefinition(base.kind, body.locale, config.promptVersion) ?? base

  const now = deps.now?.() ?? new Date()
  const recomputed = definition.recompute(body.input, now)
  const inputHash = await readingInputHash(recomputed.input)
  // 详批保存在个人空间（specs/paid-readings「报告保存与查看」）
  const resolved = await resolveDefaultWorkspace(db, user, null, deps.auth.site)
  if (!resolved) throw notFound()
  const { workspace } = resolved
  setLogContext({ workspaceId: workspace.id, userId: user.id })

  // 幂等：同一键加事务锁，生成中或已完成的报告直接返回；失败的报告允许重新生成。
  // 语言进键：同一输入换语言（如简中换繁中）是新的报告，不能跳回另一种语言的正文
  const claim = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`reading:${user.id}:${definition.kind}:${body.locale}:${inputHash}`}, 0))`,
    )
    const t = scoped(tx, workspace.id)
    const [existing] = await t
      .select(reading, {
        where: and(
          eq(reading.userId, user.id),
          eq(reading.kind, definition.kind),
          eq(reading.inputHash, inputHash),
          eq(reading.locale, body.locale),
          inArray(reading.status, ['generating', 'ready']),
          gt(reading.createdAt, new Date(now.getTime() - READING_IDEMPOTENCY_MS)),
        ) as SQL,
      })
      .orderBy(desc(reading.createdAt))
      .limit(1)
    if (existing) return { existing }
    const [created] = await t
      .insert(reading, {
        userId: user.id,
        kind: definition.kind,
        inputHash,
        input: recomputed.input,
        locale: body.locale,
        engineVersion: recomputed.engineVersion,
        promptVersion: definition.prompt.version,
        modelKey: model.key,
        credits: config.credits,
      })
      .returning()
    if (!created) throw new Error('Reading insert returned no row')
    return { created }
  })
  if (claim.existing) {
    const response: ExistingReadingResponse = {
      reading: { id: claim.existing.id, status: claim.existing.status },
    }
    return Response.json(response)
  }
  const created = claim.created

  const messages = readingMessages(definition, recomputed)
  const userText = messages.find((message) => message.role === 'user')?.text ?? ''
  let started: Awaited<ReturnType<typeof startWorkspaceChat>>
  try {
    started = await startWorkspaceChat(
      {
        slug: workspace.slug,
        modelId: model.id,
        message: { role: 'user', parts: [{ type: 'text', text: userText }] },
      },
      {
        workspaceId: workspace.id,
        userId: user.id,
        prompt: messages,
        // 按次固定价格：只有完整报告才收取设置的积分。中断、出错或章节不全（如输出截断）都全额
        // 释放预扣，报告标记失败，访客可以重新生成（用户决定：优先保证完整体验）
        pricing: {
          mode: 'per_call',
          credits: config.credits,
          chargeOn: 'success',
          limits: { maxOutputTokens: maxOutputTokens(model) },
        },
        acceptOutput: (text) =>
          readingOutputAccepted(
            definition,
            toTraditional(text, body.locale),
            body.locale,
            recomputed,
          ),
      },
      {
        ...deps,
        entitlements: readingEntitlements(model.key),
        // 详批失败一律不扣积分（同上「全额释放」的决定）：通用的「免费失败次数」用完后，聊天的零输出失败
        // 会收费，详批不适用。存进消息的结算检查点，兜底结算同样按此释放预扣
        textConfig: { ...templateConfig.ai.text, failedReplyRefund: 'all' },
      },
    )
  } catch (error) {
    // 未开始预扣（余额不足、限流等）：撤销占位，购买积分后可以立即重试
    await scoped(db, workspace.id).deleteById(reading, created.id)
    throw error
  }
  const messageId = started.metadata.messageId
  await scoped(db, workspace.id).updateById(reading, created.id, { messageId })
  const origin = siteOrigin(user.site, new URL(request.url), templateConfig)
  deps.waitUntil(
    started.done
      .then(() =>
        finalizeReading(db, {
          workspaceId: workspace.id,
          readingId: created.id,
          definition,
          email: {
            to: user.email,
            site: user.site,
            // 换浏览器打开时应用区没有别的语言线索：链接带报告语言（邮件正文同为报告语言）
            url: `${origin}${withEntryLocale(`/app/${workspace.slug}/readings/${created.id}`, body.locale)}`,
          },
          emailQueue: deps.emailQueue,
        }),
      )
      .catch((error: unknown) =>
        log.error('readings.finalize_failed', { readingId: created.id, error }),
      ),
  )
  const emailDelivery = readingEmailDelivery({
    transport: deps.emailTransport,
    queueAvailable: deps.emailQueue.available,
    email: user.email,
    emailVerified: user.emailVerified,
  })
  return started.result.toUIMessageStreamResponse({
    metadata: started.metadata,
    headers: { 'x-reading-id': created.id, [EMAIL_DELIVERY_HEADER]: emailDelivery },
  })
}

/**
 * 结算前的验收：章节齐全；年度详批另须逐月章恰好十二个小节、标题与数据生成的逐字相同、每节有正文
 * （annual-report-2027 spec「月份一致」）。不通过时全额释放预扣、报告标记失败。正文里的月份与干支不参与结算：
 * 自由文本的语境靠规则判不完，会误拒正确写法，只在生成后记 warn 日志并由评测核对（annual-months.ts）。
 * `annual-west` 的小节标题含因人而异的个人月数，按本次复算结果 `recomputed.result` 核对。
 */
export function readingOutputAccepted(
  definition: ReadingDefinition,
  text: string,
  locale: string,
  recomputed: Pick<RecomputedReading, 'result'>,
): boolean {
  if (missingSections(text, definition.prompt.sections).length > 0) return false
  if (definition.kind === ANNUAL_WEST_KIND) {
    const title = definition.prompt.sections[ANNUAL_WEST_MONTHS_SECTION_INDEX] ?? ''
    return annualMonthStructurePassed(westMonthStructure(text, title, recomputed.result))
  }
  if (definition.kind !== ANNUAL_EAST_KIND) return true
  const title = definition.prompt.sections[ANNUAL_MONTHS_SECTION_INDEX] ?? ''
  return annualMonthStructurePassed(annualMonthStructure(text, locale, title))
}

/**
 * 年度详批正文的疑点只记 warn，不改写、不拒绝：月份配对，以及 r2 示例复核汇总的地支本气十神、main hidden stem、
 * 五行偏旺偏弱与「候选」标记说法（annual-text.ts，按创建时的输入复算核对）。
 * 在报告保存之后调用，复算或检查本身出错只记一条 warn，不影响已结算报告的交付；
 * 日志只记检查名、流月序号、命中数量这类结构化信息，不写报告正文片段。
 */
export function logAnnualTextIssues(
  row: Pick<Reading, 'id' | 'locale' | 'promptVersion' | 'input' | 'createdAt'>,
  definition: ReadingDefinition,
  text: string,
) {
  const fields = { readingId: row.id, locale: row.locale, promptVersion: row.promptVersion }
  try {
    const title = definition.prompt.sections[ANNUAL_MONTHS_SECTION_INDEX] ?? ''
    const data = definition.recompute(row.input, row.createdAt).result as unknown as AnnualTextData
    const found = annualTextIssues(text, row.locale, title, data)
    const counts = Object.fromEntries(
      Object.entries(found).flatMap(([key, list]) => (list.length > 0 ? [[key, list.length]] : [])),
    )
    if (Object.keys(counts).length > 0)
      log.warn('readings.annual_text_issues', {
        ...fields,
        counts,
        monthBranchTenGodMonths: found.monthBranchTenGod.map((issue) => issue.index),
        mainHiddenStemKinds: [...new Set(found.mainHiddenStem.map((issue) => issue.kind))],
      })
    const issues = annualMonthPairs(text, row.locale, title)
    if (issues.length > 0)
      log.warn('readings.annual_month_pairs', {
        ...fields,
        count: issues.length,
        kinds: [...new Set(issues.map((issue) => issue.kind))],
      })
  } catch (error) {
    log.warn('readings.annual_text_check_failed', {
      ...fields,
      errorName: error instanceof Error ? error.name : typeof error,
    })
  }
}

/**
 * `annual-west` 正文疑点只告警（同 annual-east 的正文检查，不改写、不退款）：个人月 / 个人年数与复算数据不符，
 * 以及 west-samples-r1 复核汇总的主数写法、水逆只写起点、跨宫漏宫、逐月句数与分号（annual-west-text.ts）。
 * 复算用保存的输入与报告创建时间，与生成请求一致。同样在保存之后调用、出错只记 warn，
 * 日志只记检查名、小节序号与数量，不写正文片段。
 */
export function logWestTextIssues(
  row: Pick<Reading, 'id' | 'locale' | 'promptVersion' | 'input' | 'createdAt'>,
  definition: ReadingDefinition,
  text: string,
) {
  const fields = { readingId: row.id, locale: row.locale, promptVersion: row.promptVersion }
  try {
    const result = definition.recompute(row.input, row.createdAt).result
    const title = definition.prompt.sections[ANNUAL_WEST_MONTHS_SECTION_INDEX] ?? ''
    const found = westTextIssues(text, row.locale, title, result as unknown as WestTextData)
    const counts = Object.fromEntries(
      Object.entries(found).flatMap(([key, list]) => (list.length > 0 ? [[key, list.length]] : [])),
    )
    if (Object.keys(counts).length > 0)
      log.warn('readings.annual_west_text_issues', {
        ...fields,
        counts,
        masterNumberKinds: [...new Set(found.masterNumber.map((issue) => issue.kind))],
        retrogradeEndKinds: [...new Set(found.retrogradeEnds.map((issue) => issue.kind))],
        monthParagraphMonths: found.monthParagraphs.map((issue) => issue.index),
      })
    const issues = westMonthPairs(text, row.locale, result)
    if (issues.length > 0)
      log.warn('readings.annual_month_pairs', {
        ...fields,
        count: issues.length,
        kinds: [...new Set(issues.map((issue) => issue.kind))],
      })
  } catch (error) {
    log.warn('readings.annual_text_check_failed', {
      ...fields,
      errorName: error instanceof Error ? error.name : typeof error,
    })
  }
}

function maxOutputTokens(model: Pick<AiModel, 'paramsSchema'>): number {
  return Math.min(READING_MAX_OUTPUT_TOKENS, textModelConfig(model).maxOutputTokens)
}

/** 详批按次付费购买，不受订阅套餐的模型授权限制：在实际权益上加入后台选定的模型。 */
function readingEntitlements(modelKey: string) {
  return async (db: Database, workspaceId: string) => {
    const entitlements = await getEntitlements(db, workspaceId, {
      pastDueGraceDays: templateConfig.billing.pastDueGraceDays,
    })
    return {
      ...entitlements,
      features: { ...entitlements.features, models: [...entitlements.features.models, modelKey] },
    }
  }
}

/**
 * 按承载结算的消息同步报告：消息已结束时，有正文则补健康提示、做合规替换、加声明后保存为 ready，
 * 并投递报告邮件；无正文（积分已释放）标记 failed。消息仍在生成时不处理，由后续读取再同步。
 * 只更新 generating 的报告，重复调用不重复发信。
 */
export async function finalizeReading(
  db: Database,
  options: {
    workspaceId: string
    readingId: string
    definition: ReadingDefinition
    email?: { to: string; site: SiteId; url: string }
    emailQueue?: ReadingDeps['emailQueue']
  },
): Promise<Reading | null> {
  const s = scoped(db, options.workspaceId)
  const row = await s.findById(reading, options.readingId)
  if (row.status !== 'generating' || !row.messageId) return null
  const [message] = await s
    .select(aiMessage, {
      where: eq(aiMessage.id, row.messageId),
      fields: { status: aiMessage.status, parts: aiMessage.parts },
    })
    .limit(1)
  if (!message || message.status === 'streaming') return null
  const text = messageText(message.parts).trim()
  let update: Pick<Reading, 'status' | 'content'>
  let delivered: string | undefined
  if (!text || message.status !== 'completed') {
    // 未完整完成的报告（含章节不全被拒收）积分已在结算时释放，不保存残缺正文
    if (text)
      log.warn('readings.sections_incomplete', {
        readingId: row.id,
        kind: row.kind,
        messageStatus: message.status,
        missing: missingSections(
          toTraditional(text, row.locale),
          options.definition.prompt.sections,
        ),
      })
    update = { status: 'failed', content: '' }
  } else {
    const { definition } = options
    // 繁中字形补正（所有版本）+ v4 兜底（简中繁体字、年份干支 / 个人年数按数据改正，guard.ts）。
    // 窗口起点取报告创建时的 UTC 年，与生成请求复算时一致
    const guarded = deliveredReadingText(text, {
      locale: row.locale,
      promptVersion: row.promptVersion,
      years: guardApplies(row.promptVersion)
        ? readingGuardYears(row.kind, row.createdAt.getUTCFullYear(), row.input)
        : [],
    })
    logGuard(row, guarded.report)
    delivered = guarded.text
    const checked = checkCompliance(ensureHealthNotice(guarded.text, definition), row.locale)
    if (checked.violations.length > 0)
      log.warn('readings.compliance_replaced', {
        readingId: row.id,
        kind: row.kind,
        promptVersion: row.promptVersion,
        violations: checked.violations,
      })
    update = { status: 'ready', content: withDisclaimer(checked.content, definition) }
  }
  const [saved] = await s
    .update(reading, update, and(eq(reading.id, row.id), eq(reading.status, 'generating')) as SQL)
    .returning()
  if (!saved) return null
  // 正文检查放在保存之后：只记日志，出错也不影响交付（logAnnualTextIssues 内部兜住）
  if (saved.status === 'ready' && delivered !== undefined) {
    if (row.kind === ANNUAL_EAST_KIND) logAnnualTextIssues(row, options.definition, delivered)
    if (row.kind === ANNUAL_WEST_KIND) logWestTextIssues(row, options.definition, delivered)
  }
  if (saved.status === 'ready' && options.email && options.emailQueue)
    await sendReadingEmail(options.emailQueue, {
      ...options.email,
      locale: saved.locale,
      id: saved.id,
      title: readingTitle(saved.kind, saved.locale),
    })
  return saved
}

/**
 * 兜底只记次数，不记正文（日志不含报告内容）。仍有无法改正的年份标题时只告警、照常保存：
 * 流式正文已展示、积分已按完整报告结算，重新生成需要再调用一次模型并改动计费，代价远大于单处笔误。
 */
function logGuard(
  row: Pick<Reading, 'id' | 'kind' | 'locale' | 'promptVersion'>,
  report: GuardReport,
) {
  const fields = {
    readingId: row.id,
    kind: row.kind,
    locale: row.locale,
    promptVersion: row.promptVersion,
    glyphs: report.glyphs,
    ganzhi: report.ganzhi,
    personalYear: report.personalYear,
    unresolved: report.unresolved,
    terms: report.terms,
  }
  if (report.unresolved > 0) log.warn('readings.guard_unresolved', fields)
  else if (guardChanged(report)) log.info('readings.guard_corrected', fields)
}

/**
 * 读取报告时补做收尾：按报告记录的提示词版本取定义，生成中管理员切换版本不影响章节检查
 * （spec「已生成报告不受版本切换影响」）。记录的版本已不在注册表时回退默认版本并告警，照常保存。
 */
export async function finalizeRecordedReading(
  db: Database,
  workspaceId: string,
  row: Pick<Reading, 'id' | 'kind' | 'locale' | 'promptVersion'>,
): Promise<Reading | null> {
  const definition = resolveReadingDefinition(row.kind, row.locale, row.promptVersion)
  if (!definition) return null
  return finalizeReading(db, { workspaceId, readingId: row.id, definition })
}

async function sendReadingEmail(
  queue: ReadingDeps['emailQueue'],
  email: { to: string; site: SiteId; url: string; locale: string; id: string; title: string },
) {
  const requestId = getLogContext()?.requestId
  try {
    await requireCapability(queue, 'Email queue').send({
      v: EMAIL_QUEUE_MESSAGE_VERSION,
      to: email.to,
      site: email.site,
      locale: email.locale,
      appName: siteBrandName(templateConfig, email.site, email.locale),
      idempotencyKey: `reading-ready:${email.id}`,
      template: 'reading-ready',
      props: { url: email.url, title: email.title },
      ...(requestId ? { requestId } : {}),
    })
  } catch (error) {
    // 报告已保存并可在列表中查看，邮件失败只记录
    log.error('readings.email_failed', { readingId: email.id, error })
  }
}
