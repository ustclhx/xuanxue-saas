import { AI_PROVIDER_NOT_CONFIGURED } from '@xuanxue/ai'
import { createAuth } from '@xuanxue/auth'
import { yearMonths } from '@xuanxue/bazi'
import { defineTemplateConfig } from '@xuanxue/config'
import { getCreditBalance, grant } from '@xuanxue/credits'
import {
  aiConversation,
  aiMessage,
  aiMessageFeedback,
  aiModel,
  auditLog,
  dbSettingStore,
  getSetting,
  READING_KINDS,
  type SettingKey,
  type SettingStore,
  scoped,
  setting,
  settingDefaults,
  user,
} from '@xuanxue/db'
import type { EmailQueueMessage } from '@xuanxue/email/queue'
import { AppError, newId } from '@xuanxue/shared'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { and, desc, eq, inArray, like, type SQL } from 'drizzle-orm'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { runAdminAction } from '../src/features/admin/action.ts'
import {
  invalidateReadingSettings,
  READING_SETTING_KEYS,
  readingSettingsInput,
  writeReadingSettings,
} from '../src/features/admin/settings-readings.ts'
import { startSubjectConversation } from '../src/features/ai/subject-chat.server.ts'
import { formValuesOf } from '../src/features/profiles/prefill.ts'
import { createProfile, deleteProfile, updateProfile } from '../src/features/profiles/service.ts'
import {
  ANNUAL_MONTHS_SECTION_INDEX,
  ANNUAL_WEST_MONTHS_SECTION_INDEX,
  westMonthHeadings,
} from '../src/features/readings/annual-months.ts'
import { ANNUAL_REPORT_YEAR, monthHeading } from '../src/features/readings/annual-report.ts'
import { readingDefinition } from '../src/features/readings/catalog.ts'
import { readingConfig } from '../src/features/readings/config.ts'
import { listedConversation } from '../src/features/readings/conversation-visibility.ts'
import { deleteReadingWithContent } from '../src/features/readings/delete.ts'
import { workspaceContentDeletionStep } from '../src/features/readings/deletion.server.ts'
import {
  finalizeRecordedReading,
  handleReadingRequest,
  type ReadingDeps,
} from '../src/features/readings/generate.ts'
import { yearGanzhi } from '../src/features/readings/guard.ts'
import { birthUnlock } from '../src/features/readings/unlock-requests.ts'
import { createAdminTestDb } from './admin-test-resources.ts'
import { deleteStepUpSessions, stepUpSession } from './step-up-fixtures.ts'

// add-reading-monetization tasks.md 1.2：后台修改详批设置后前台读取到新值。
// tasks.md 2.4：其余四种详批各一个成功生成的用例。
// tasks.md 2.2：POST /api/readings 的成功结算、无输出失败退回、连续点击不重复扣费；
// 模型一律为 AI SDK 的模拟模型（fake provider），不发起真实调用。

// iztro 在 vitest workers 池的 CJS 回退加载下取不到 lunar-typescript 的导出（vite dev 与构建产物正常），
// 集成测试改用固定的紫微命盘；复算本身由 catalog.test.ts 在 Node 中对照真实引擎验证。
// 生成后的年度正文检查出错不能打断交付（PR #409 审查）：用开关让检查抛错
const annualTextCheck = vi.hoisted(() => ({ fail: false }))
vi.mock('../src/features/readings/annual-text.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/features/readings/annual-text.ts')>()
  return {
    ...original,
    annualTextIssues: (...args: Parameters<typeof original.annualTextIssues>) => {
      if (annualTextCheck.fail) throw new Error('annual text check failed')
      return original.annualTextIssues(...args)
    },
  }
})

vi.mock('@xuanxue/bazi/ziwei', () => ({
  computeZiwei: (input: { time: unknown }) =>
    input.time === null
      ? { status: 'requiresHour', engineVersion: '1.0.0' }
      : {
          status: 'ok',
          engineVersion: '1.0.0',
          used: { year: 1990, month: 5, day: 17, hour: 8, minute: 30 },
          timeIndex: 4,
          fiveElementsClass: 'fire6th',
          soulPalaceBranch: 'chou',
          bodyPalaceBranch: 'you',
          palaces: [
            {
              key: 'soul',
              stem: 'ji',
              branch: 'chou',
              isBodyPalace: false,
              majorStars: [{ star: 'ziwei', brightness: 'miao', mutagen: null }],
            },
          ],
          mutagens: [],
        },
}))

const db = createAdminTestDb()
const sql = db.$client
const APP_URL = 'http://localhost:3000'
const PASSWORD = 'correct-horse-battery-staple'
const EMAIL_DOMAIN = `${newId()}.web-readings-test.example`
const MODEL_KEY_PREFIX = `readings-test-${newId()}-`
const BIRTH = {
  calendar: 'solar',
  year: 1990,
  month: 5,
  day: 17,
  time: { hour: 8, minute: 30 },
  gender: 'female',
  location: { city: 'taipei' },
}
// 繁中八字的代码默认版本（v4 起含「流年逐年」）；取注册表的章节，默认版本变化时用例不需跟着改
const SECTIONS = readingDefinition('bazi-full', 'zh-Hant')?.prompt.sections ?? []
const REPORT = SECTIONS.map((title) =>
  title === '財運'
    ? `## ${title}\n\n財運平穩，宜量入为出。\n\n今年可以買進台積電股票。`
    : `## ${title}\n\n${title}的內容。`,
).join('\n\n')

const auth = createAuth(
  { BETTER_AUTH_SECRET: 'test-secret-0123456789-abcdefghijklmnopqrstuvwxyz', APP_URL },
  db,
  {
    site: 'west',
    config: defineTemplateConfig({
      app: { name: 'TestApp', url: APP_URL, supportEmail: 'support@example.test' },
      auth: { oauth: [], turnstile: false },
    }),
    sendEmail: async () => {},
  },
)

async function member(credits: number) {
  const email = `reader-${newId()}@${EMAIL_DOMAIN}`
  const post = (path: string, body: unknown) =>
    auth.handler(
      new Request(`${APP_URL}/api/auth${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: APP_URL },
        body: JSON.stringify(body),
      }),
    )
  const signUp = await post('/sign-up/email', { email, password: PASSWORD, name: 'Reader' })
  expect(signUp.status).toBe(200)
  const { user: created } = (await signUp.json()) as { user: { id: string } }
  const signIn = await post('/sign-in/email', { email, password: PASSWORD })
  const cookie = signIn.headers
    .getSetCookie()
    .map((c) => c.split(';')[0] ?? '')
    .join('; ')
  const [ws] = await sql<{ id: string; slug: string }[]>`
    select id, slug from organization where id = ${created.id}`
  if (!ws) throw new Error('personal workspace missing')
  if (credits > 0)
    await grant(db, { workspaceId: ws.id, source: 'admin', sourceRef: newId(), amount: credits })
  return { userId: created.id, workspaceId: ws.id, slug: ws.slug, cookie, email }
}

async function textModel() {
  const key = `${MODEL_KEY_PREFIX}${newId()}`
  await db.insert(aiModel).values({
    key,
    kind: 'text',
    provider: 'mock',
    providerModelId: 'mock-model',
    // 模型自身按 token 计费；详批以按次快照覆盖
    pricing: { mode: 'token', inputPer1k: 1, outputPer1k: 1 },
  })
  return key
}

function reportModel(text: string) {
  const chunks = text.match(/.{1,16}/gs) ?? []
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'text-start' as const, id: 't1' },
          ...chunks.map((delta) => ({ type: 'text-delta' as const, id: 't1', delta })),
          { type: 'text-end' as const, id: 't1' },
          {
            type: 'finish' as const,
            finishReason: { unified: 'stop' as const, raw: undefined },
            usage: {
              inputTokens: {
                total: 900,
                noCache: 900,
                cacheRead: undefined,
                cacheWrite: undefined,
              },
              outputTokens: { total: 2500, text: 2500, reasoning: undefined },
            },
          },
        ],
      }),
    }),
  })
}

/** 输出任何内容前就失败的服务商 */
function failingModel() {
  return new MockLanguageModelV4({
    doStream: async () => {
      throw new Error('provider down')
    },
  })
}

/** 只在 `release()` 后才继续输出，用于在生成过程中再次点击 */
function gatedModel(text: string) {
  let open!: () => void
  const gate = new Promise<void>((resolve) => {
    open = resolve
  })
  const model = new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream({
        async start(controller) {
          controller.enqueue({ type: 'text-start', id: 't1' })
          controller.enqueue({ type: 'text-delta', id: 't1', delta: text.slice(0, 20) })
          await gate
          controller.enqueue({ type: 'text-delta', id: 't1', delta: text.slice(20) })
          controller.enqueue({ type: 'text-end', id: 't1' })
          controller.enqueue({
            type: 'finish',
            finishReason: { unified: 'stop', raw: undefined },
            usage: {
              inputTokens: {
                total: 900,
                noCache: 900,
                cacheRead: undefined,
                cacheWrite: undefined,
              },
              outputTokens: { total: 2500, text: 2500, reasoning: undefined },
            },
          })
          controller.close()
        },
      }),
    }),
  })
  return { model, release: () => open() }
}

function settingsFor(modelKey: string, overrides: Partial<Record<SettingKey, unknown>> = {}) {
  const store: SettingStore = {
    async find(key) {
      if (key in overrides) return overrides[key as SettingKey]
      if (key.endsWith('.modelKey')) return modelKey
      // 用例按「设置的积分」结算，固定为 100 积分，与代码默认值（2026-11-17 起为 10）解耦
      if (key.endsWith('.credits')) return 100
      return undefined
    },
  }
  return { store }
}

function deps(model: MockLanguageModelV4, modelKey: string, overrides = {}) {
  const pending: Promise<unknown>[] = []
  const sent: EmailQueueMessage[] = []
  const value: ReadingDeps = {
    db,
    auth,
    env: {},
    waitUntil: (promise) => {
      pending.push(promise)
    },
    languageModelFactory: () => model,
    retryDelay: async () => {},
    settings: settingsFor(modelKey, overrides),
    emailQueue: {
      available: true,
      value: {
        send: async (message) => {
          sent.push(message)
        },
      },
    },
  }
  return { deps: value, sent, settled: () => Promise.all(pending) }
}

function post(who: { cookie: string }, body: unknown, readingDeps: ReadingDeps) {
  return handleReadingRequest(
    new Request(`${APP_URL}/api/readings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: who.cookie },
      body: JSON.stringify(body),
    }),
    readingDeps,
  )
}

const unlock = (input: unknown = BIRTH) => ({
  kind: 'bazi-full',
  input,
  locale: 'zh-Hant',
  site: 'east',
})

async function readings(workspaceId: string) {
  return sql<
    { id: string; status: string; content: string; credits: number; message_id: string | null }[]
  >`select id, status, content, credits, message_id from reading
    where workspace_id = ${workspaceId} order by id`
}

async function holds(workspaceId: string) {
  return sql<{ status: string; amount: number; captured_amount: number }[]>`
    select status, amount, captured_amount from credit_hold where workspace_id = ${workspaceId}`
}

afterAll(async () => {
  const ids = sql`select id from "user" where email like ${`%@${EMAIL_DOMAIN}`}`
  await sql`delete from reading where workspace_id in (${ids})`
  await sql`delete from ai_message_feedback where workspace_id in (${ids})`
  await sql`delete from ai_message where workspace_id in (${ids})`
  await sql`delete from ai_conversation where workspace_id in (${ids})`
  await sql`delete from credit_hold_allocation where hold_id in
    (select id from credit_hold where workspace_id in (${ids}))`
  await sql`delete from credit_ledger where workspace_id in (${ids})`
  await sql`delete from credit_hold where workspace_id in (${ids})`
  await sql`delete from credit_grant where workspace_id in (${ids})`
  await sql`delete from credit_debt where workspace_id in (${ids})`
  await sql`delete from session where user_id in (${ids})`
  await sql`delete from account where user_id in (${ids})`
  await sql`delete from member where user_id in (${ids})`
  await sql`delete from organization where id in (${ids})`
  await sql`delete from "user" where id in (${ids})`
  await db.delete(aiModel).where(like(aiModel.key, `${MODEL_KEY_PREFIX}%`))
})

describe('POST /api/readings', () => {
  it('成功：按设置的积分结算，保存带声明、已做合规替换的报告并投递报告邮件', async () => {
    const who = await member(300)
    const modelKey = await textModel()
    const run = deps(reportModel(REPORT), modelKey)
    const response = await post(who, unlock(), run.deps)
    expect(response.status).toBe(200)
    const readingId = response.headers.get('x-reading-id')
    expect(readingId).toBeTruthy()
    // 未配置发信通道（log）：邮件照常入队（jobs 只记录），但前台不提「已寄信」
    expect(response.headers.get('x-reading-email')).toBe('none')
    const stream = await response.text()
    expect(stream).toContain('總論')
    await run.settled()

    expect((await getCreditBalance(db, who.workspaceId)).available).toBe(200)
    expect(await holds(who.workspaceId)).toEqual([
      { status: 'captured', amount: 100, captured_amount: 100 },
    ])
    const [saved] = await readings(who.workspaceId)
    expect(saved).toMatchObject({ id: readingId, status: 'ready', credits: 100 })
    expect(saved?.content.startsWith('> 本報告依傳統命理推算')).toBe(true)
    expect(saved?.content).not.toContain('台積電')
    // 混入的简体字在保存前换成繁体
    expect(saved?.content).toContain('財運平穩，宜量入為出。')
    expect(saved?.content).toContain('理財與投資決策請依自身狀況審慎評估')
    expect(saved?.content).toContain('如有不適請諮詢專業醫師。')
    const [row] = await sql<{ model_key: string; prompt_version: string; locale: string }[]>`
      select model_key, prompt_version, locale from reading where id = ${readingId}`
    expect(row).toEqual({ model_key: modelKey, prompt_version: 'bazi-full.v4', locale: 'zh-Hant' })
    expect(run.sent).toEqual([
      expect.objectContaining({
        template: 'reading-ready',
        site: 'west',
        appName: 'Arcanumber',
        to: who.email,
        locale: 'zh-Hant',
        idempotencyKey: `reading-ready:${readingId}`,
        // 测试请求来自未登记的 localhost:3000，链接保留请求 origin（已登记 Host 的跨站规范地址见 site.test.ts）
        props: {
          url: `${APP_URL}/app/${who.slug}/readings/${readingId}?lang=zh-Hant`,
          title: '完整命盤分析',
        },
      }),
    ])
    // 报告关联承载预扣与结算的消息，超时兜底沿用 ai_message 处理器
    expect(saved?.message_id).toBeTruthy()
  })

  it('发信通道为 resend 且邮箱已验证时，响应标明报告邮件已入队；未验证时不提邮件', async () => {
    const modelKey = await textModel()
    const unverified = await member(300)
    const first = deps(reportModel(REPORT), modelKey)
    const plain = await post(unverified, unlock(), { ...first.deps, emailTransport: 'resend' })
    expect(plain.headers.get('x-reading-email')).toBe('none')
    await plain.text()
    await first.settled()

    const verified = await member(300)
    await sql`update "user" set email_verified = true where id = ${verified.userId}`
    const second = deps(reportModel(REPORT), modelKey)
    const response = await post(verified, unlock(), { ...second.deps, emailTransport: 'resend' })
    expect(response.status).toBe(200)
    expect(response.headers.get('x-reading-email')).toBe('queued')
    await response.text()
    await second.settled()
    expect(second.sent).toEqual([expect.objectContaining({ to: verified.email })])
  })

  it('模型在输出任何内容前失败：预扣全额退回，报告标记失败且可以重试', async () => {
    const who = await member(150)
    const modelKey = await textModel()
    const failed = deps(failingModel(), modelKey)
    const response = await post(who, unlock(), failed.deps)
    await response.text()
    await failed.settled()
    expect((await getCreditBalance(db, who.workspaceId)).available).toBe(150)
    expect(await holds(who.workspaceId)).toEqual([
      { status: 'released', amount: 100, captured_amount: 0 },
    ])
    expect((await readings(who.workspaceId)).map((r) => r.status)).toEqual(['failed'])
    expect(failed.sent).toEqual([])

    const retry = deps(reportModel(REPORT), modelKey)
    const again = await post(who, unlock(), retry.deps)
    expect(again.headers.get('x-reading-id')).toBeTruthy()
    await again.text()
    await retry.settled()
    expect((await readings(who.workspaceId)).map((r) => r.status)).toEqual(['failed', 'ready'])
    expect((await getCreditBalance(db, who.workspaceId)).available).toBe(50)
  })

  it('一小时内第 4 次零输出失败也不扣积分：详批不适用通用的「免费失败次数」', async () => {
    // ai.freeFailures 默认一小时 3 次；聊天的零输出失败超过次数后会收费，详批失败一律释放预扣
    const who = await member(150)
    const modelKey = await textModel()
    for (let attempt = 0; attempt < 4; attempt++) {
      const failed = deps(failingModel(), modelKey)
      const response = await post(who, unlock(), failed.deps)
      await response.text()
      await failed.settled()
    }
    expect((await getCreditBalance(db, who.workspaceId)).available).toBe(150)
    expect(await holds(who.workspaceId)).toEqual(
      Array.from({ length: 4 }, () => ({ status: 'released', amount: 100, captured_amount: 0 })),
    )
    expect((await readings(who.workspaceId)).map((r) => r.status)).toEqual([
      'failed',
      'failed',
      'failed',
      'failed',
    ])
  })

  it('模型正常结束但章节不全（如输出截断）：预扣全额退回，报告标记失败、不保存残缺正文', async () => {
    const who = await member(150)
    const modelKey = await textModel()
    const partial = deps(reportModel('## 總論\n\n只寫了總論就結束。'), modelKey)
    const response = await post(who, unlock(), partial.deps)
    expect(response.status).toBe(200)
    await response.text()
    await partial.settled()
    expect((await getCreditBalance(db, who.workspaceId)).available).toBe(150)
    expect(await holds(who.workspaceId)).toEqual([
      { status: 'released', amount: 100, captured_amount: 0 },
    ])
    const [saved] = await readings(who.workspaceId)
    expect(saved).toMatchObject({ status: 'failed', content: '' })
    expect(partial.sent).toEqual([])
  })

  it('生成过程中再次点击（含携带篡改命盘的请求）：返回同一份报告，不重复扣费', async () => {
    const who = await member(300)
    const modelKey = await textModel()
    const gated = gatedModel(REPORT)
    const first = deps(gated.model, modelKey)
    const response = await post(who, unlock(), first.deps)
    const readingId = response.headers.get('x-reading-id')

    const second = deps(reportModel(REPORT), modelKey)
    const clicked = await post(
      who,
      unlock({ chart: { dayMaster: 'gui' }, ...BIRTH, month: 5 }),
      second.deps,
    )
    expect(clicked.status).toBe(200)
    expect(await clicked.json()).toEqual({ reading: { id: readingId, status: 'generating' } })

    gated.release()
    await response.text()
    await first.settled()
    await second.settled()
    expect((await readings(who.workspaceId)).map((r) => r.id)).toEqual([readingId])
    expect(await holds(who.workspaceId)).toHaveLength(1)
    expect((await getCreditBalance(db, who.workspaceId)).available).toBe(200)

    // 已完成的报告在 10 分钟内仍按同一请求返回
    const third = deps(reportModel(REPORT), modelKey)
    expect(await (await post(who, unlock(), third.deps)).json()).toEqual({
      reading: { id: readingId, status: 'ready' },
    })
    expect((await getCreditBalance(db, who.workspaceId)).available).toBe(200)

    // 同一输入换语言是新的报告，不跳回另一种语言的正文
    const fourth = deps(reportModel(REPORT), modelKey)
    const otherLocale = await post(who, { ...unlock(), locale: 'zh-Hans' }, fourth.deps)
    expect(otherLocale.headers.get('x-reading-id')).not.toBe(readingId)
    await otherLocale.text()
    await fourth.settled()
    expect(await readings(who.workspaceId)).toHaveLength(2)
  })

  it('余额不足返回 402 且不留下报告；关闭或未选定模型的详批返回 404', async () => {
    const who = await member(50)
    const modelKey = await textModel()
    const poor = deps(reportModel(REPORT), modelKey)
    const response = await post(who, unlock(), poor.deps)
    expect(response.status).toBe(402)
    expect(await response.json()).toMatchObject({ error: { code: 'INSUFFICIENT_CREDITS' } })
    expect(await readings(who.workspaceId)).toEqual([])

    const disabled = deps(reportModel(REPORT), modelKey, { 'readings.bazi-full.enabled': false })
    expect((await post(who, unlock(), disabled.deps)).status).toBe(404)
    const unset = deps(reportModel(REPORT), '')
    expect((await post(who, unlock(), unset.deps)).status).toBe(404)
    // 模型已选定但部署缺 Provider 配置（生产缺 DEEPSEEK_API_KEY）：503，不留报告、不扣积分
    const rich = await member(500)
    const noProvider = deps(reportModel(REPORT), modelKey)
    const unconfigured = await post(rich, unlock(), {
      ...noProvider.deps,
      languageModelFactory: () => {
        throw new AppError(AI_PROVIDER_NOT_CONFIGURED, 'not configured', { status: 503 })
      },
    })
    expect(unconfigured.status).toBe(503)
    expect(await unconfigured.json()).toMatchObject({ error: { code: 'READING_UNAVAILABLE' } })
    expect(await readings(rich.workspaceId)).toEqual([])
    expect((await getCreditBalance(db, rich.workspaceId)).available).toBe(500)
    // 语言与站点不匹配、输入非法
    expect((await post(who, { ...unlock(), locale: 'ko' }, poor.deps)).status).toBe(400)
    expect((await post(who, unlock({ ...BIRTH, month: 13 }), poor.deps)).status).toBe(400)
    // 东方站英文八字 / 紫微已通过真实评测（readings-east-en@v3），由普通生成用例覆盖；
    // 西方站提交 en 八字属站点不符（release.ts readingSite）：400。不扣费、不留报告
    const rich2 = await member(500)
    expect((await post(rich2, { ...unlock(), locale: 'en', site: 'west' }, poor.deps)).status).toBe(
      400,
    )
    expect(await readings(rich2.workspaceId)).toEqual([])
    expect((await getCreditBalance(db, rich2.workspaceId)).available).toBe(500)
  })

  it('未登录返回 401', async () => {
    const modelKey = await textModel()
    const run = deps(reportModel(REPORT), modelKey)
    expect((await post({ cookie: '' }, unlock(), run.deps)).status).toBe(401)
  })
})

describe('提示词版本切换（readings-prompt-v4-yearly tasks.md 2.4）', () => {
  /** 用于切换测试的非默认版本与语言 */
  // 代码默认已是 v4，切换测试改用仍登记、可回滚的简中 v3
  const SWITCHED = { kind: 'bazi-full', locale: 'zh-Hans', version: 'bazi-full.v3' } as const
  const VERSION_KEY = `readings.${SWITCHED.kind}.promptVersion` as const

  const switchedReport = () => {
    const definition = readingDefinition(SWITCHED.kind, SWITCHED.locale, {
      promptVersion: SWITCHED.version,
    })
    if (!definition) throw new Error('switched version missing')
    return definition.prompt.sections.map((title) => `## ${title}\n\n${title}…`).join('\n\n')
  }
  const request = () => ({
    kind: SWITCHED.kind,
    input: BIRTH,
    locale: SWITCHED.locale,
    site: 'east',
  })
  const promptVersionOf = async (id: string | null) =>
    (
      await sql<{ prompt_version: string }[]>`
      select prompt_version from reading where id = ${id}`
    )[0]?.prompt_version

  it('按设置的版本生成并记录；切换后幂等窗口内再次解锁仍返回已有报告且不重复扣费', async () => {
    const who = await member(300)
    const modelKey = await textModel()
    const run = deps(reportModel(switchedReport()), modelKey, { [VERSION_KEY]: SWITCHED.version })
    const response = await post(who, request(), run.deps)
    expect(response.status).toBe(200)
    const readingId = response.headers.get('x-reading-id')
    await response.text()
    await run.settled()
    expect(await promptVersionOf(readingId)).toBe(SWITCHED.version)
    expect((await readings(who.workspaceId))[0]).toMatchObject({ status: 'ready' })

    // 管理员切回默认版本后，同一输入在 10 分钟内仍返回已有报告
    const again = deps(reportModel(switchedReport()), modelKey, { [VERSION_KEY]: '' })
    expect(await (await post(who, request(), again.deps)).json()).toEqual({
      reading: { id: readingId, status: 'ready' },
    })
    expect((await getCreditBalance(db, who.workspaceId)).available).toBe(200)
    expect(await promptVersionOf(readingId)).toBe(SWITCHED.version)
  })

  it('非法版本值：生成使用代码默认版本', async () => {
    const who = await member(100)
    const modelKey = await textModel()
    const run = deps(reportModel(REPORT), modelKey, { 'readings.bazi-full.promptVersion': 'x.v9' })
    const response = await post(who, unlock(), run.deps)
    const readingId = response.headers.get('x-reading-id')
    await response.text()
    await run.settled()
    expect(await promptVersionOf(readingId)).toBe(
      readingDefinition('bazi-full', 'zh-Hant')?.prompt.version,
    )
  })

  it('生成中切换版本：读取时的收尾按报告记录的版本进行，报告保存为 ready', async () => {
    const who = await member(100)
    const modelKey = await textModel()
    const run = deps(reportModel(switchedReport()), modelKey, { [VERSION_KEY]: SWITCHED.version })
    const response = await post(who, request(), run.deps)
    const readingId = response.headers.get('x-reading-id')
    await response.text()
    await run.settled()
    // 模拟后台同步未完成：报告仍是 generating，读取时才收尾；此时设置已切回默认版本
    await sql`update reading set status = 'generating', content = '' where id = ${readingId}`
    const [row] = await sql<{ id: string; kind: string; locale: string; prompt_version: string }[]>`
      select id, kind, locale, prompt_version from reading where id = ${readingId}`
    if (!row) throw new Error('reading missing')
    const saved = await finalizeRecordedReading(db, who.workspaceId, {
      id: row.id,
      kind: row.kind as typeof SWITCHED.kind,
      locale: row.locale,
      promptVersion: row.prompt_version,
    })
    expect(saved).toMatchObject({ status: 'ready', promptVersion: SWITCHED.version })
    expect(saved?.content).toContain(switchedReport().split('\n')[0])
  })
})

describe('v4 生成后兜底（readings-prompt-v4-yearly tasks 4.3）', () => {
  const VERSION = 'bazi-full.v4'
  /** 简中 v4 报告：流年小节中第二年写成第一年的干支、正文夹繁体字「變」 */
  const sloppyReport = () => {
    const definition = readingDefinition('bazi-full', 'zh-Hans', { promptVersion: VERSION })
    if (!definition) throw new Error('v4 missing')
    const year = new Date().getUTCFullYear()
    const yearly = [year, year + 1]
      .map((y) => `### ${y} ${yearGanzhi(year).hanzi}\n\n这一年稳步推进。`)
      .join('\n\n')
    return definition.prompt.sections
      .map((title) =>
        title === '流年逐年' ? `## ${title}\n\n${yearly}` : `## ${title}\n\n${title}有所變化。`,
      )
      .join('\n\n')
  }

  it('保存的正文已改正，承载消息保留模型原文', async () => {
    const who = await member(100)
    const modelKey = await textModel()
    const raw = sloppyReport()
    const run = deps(reportModel(raw), modelKey, { 'readings.bazi-full.promptVersion': VERSION })
    const response = await post(
      who,
      { kind: 'bazi-full', input: BIRTH, locale: 'zh-Hans', site: 'east' },
      run.deps,
    )
    expect(response.status).toBe(200)
    await response.text()
    await run.settled()
    const [saved] = await readings(who.workspaceId)
    expect(saved).toMatchObject({ status: 'ready' })
    const next = new Date().getUTCFullYear() + 1
    expect(saved?.content).toContain(`### ${next} ${yearGanzhi(next).hanzi}`)
    expect(saved?.content).not.toContain('變')
    expect(saved?.content).toContain('有所变化')
    const [message] = await sql<{ parts: unknown }[]>`
      select parts from ai_message where id = ${saved?.message_id ?? null}`
    expect(JSON.stringify(message?.parts)).toContain('變')
  })
})

describe('用出生档案预填后解锁（add-birth-profiles-daily-horoscope 6.4）', () => {
  it('报告保存解锁时的输入快照：之后修改或删除档案，报告输入与正文不变，令牌不含档案', async () => {
    const who = await member(300)
    const ctx = { db, workspaceId: who.workspaceId, userId: who.userId }
    const profile = await createProfile(ctx, 'east', {
      label: '本人',
      relation: 'self',
      birth: BIRTH,
    })
    // 与工具页相同的链路：档案 → 表单值 → 解锁请求（input 为请求体，share 进入解锁令牌）
    const request = birthUnlock(formValuesOf(profile, 'zh-Hant'))
    if (!request) throw new Error('profile prefill should produce an unlock request')
    expect(JSON.stringify(request.share)).not.toContain(profile.id)
    expect(Object.keys(request.share).some((key) => /name|profile/i.test(key))).toBe(false)

    const modelKey = await textModel()
    const run = deps(reportModel(REPORT), modelKey)
    const response = await post(who, unlock(request.input), run.deps)
    expect(response.status).toBe(200)
    await response.text()
    await run.settled()
    const [before] = await sql<{ id: string; input: unknown; content: string }[]>`
      select id, input, content from reading where workspace_id = ${who.workspaceId}`
    expect(before?.input).toMatchObject({ year: 1990, month: 5, day: 17 })
    expect(JSON.stringify(before?.input)).not.toContain(profile.id)

    await updateProfile(ctx, 'east', profile.id, {
      label: '本人',
      relation: 'self',
      birth: { ...BIRTH, time: { hour: 22, minute: 0 } },
    })
    await deleteProfile(ctx, profile.id)
    const [after] = await sql<{ id: string; input: unknown; content: string }[]>`
      select id, input, content from reading where workspace_id = ${who.workspaceId}`
    expect(after).toEqual(before)
  })
})

describe('删除（隐私政策「如何删除数据」）', () => {
  async function generated(who: Awaited<ReturnType<typeof member>>, input: unknown = BIRTH) {
    const run = deps(reportModel(REPORT), await textModel())
    const response = await post(who, unlock(input), run.deps)
    const id = response.headers.get('x-reading-id')
    await response.text()
    await run.settled()
    if (!id) throw new Error('reading id missing')
    return id
  }
  const conversationParts = (workspaceId: string) =>
    sql<{ parts: unknown[]; title: string }[]>`
      select m.parts, c.title from ai_message m join ai_conversation c on c.id = m.conversation_id
      where m.workspace_id = ${workspaceId}`

  it('删除一份报告时一并清空其 AI 对话正文与会话标题', async () => {
    const who = await member(100)
    const id = await generated(who)
    expect((await conversationParts(who.workspaceId)).some((row) => row.parts.length > 0)).toBe(
      true,
    )

    expect(await deleteReadingWithContent(db, who.workspaceId, id)).toBe(true)
    expect(await readings(who.workspaceId)).toEqual([])
    expect(await conversationParts(who.workspaceId)).toEqual([
      { parts: [], title: '' },
      { parts: [], title: '' },
    ])
    // 其他空间的报告不能删
    const other = await member(0)
    expect(await deleteReadingWithContent(db, other.workspaceId, id)).toBe(false)
  })

  // adopt-subject-chat-readings tasks.md 5.2：隐私政策「删除报告会一并清除追问对话」
  it('删除报告时一并清除追问对话：正文与上下文清空、反馈删除、两个列表都不再显示，积分流水不变', async () => {
    const who = await member(200)
    const id = await generated(who)
    const keep = await generated(who, { ...BIRTH, year: 1991 })
    const ctx = { db, workspaceId: who.workspaceId, userId: who.userId, locale: 'zh-Hant' }
    const s = scoped(db, who.workspaceId)
    // 两段追问对话，各有一问一答；其中一条回复带点踩反馈（含文字）
    const followUps: string[] = []
    let replyId = ''
    for (const question of ['事業章節怎麼理解？', '健康要注意什麼？']) {
      const { id: conversationId } = await startSubjectConversation(ctx, { type: 'reading', id })
      followUps.push(conversationId)
      await s.insert(aiMessage, {
        conversationId,
        role: 'user',
        parts: [{ type: 'text', text: question }],
        status: 'completed',
      })
      const [reply] = await s
        .insert(aiMessage, {
          conversationId,
          role: 'assistant',
          parts: [{ type: 'text', text: `依報告事業章節：${question}` }],
          status: 'completed',
        })
        .returning({ id: aiMessage.id })
      replyId = reply?.id ?? ''
    }
    await s.insert(aiMessageFeedback, {
      messageId: replyId,
      userId: who.userId,
      rating: 'down',
      reason: 'inaccurate',
      comment: '和報告第三章不一致',
    })
    // 另一份报告的追问与普通对话不受影响
    const { id: otherFollowUp } = await startSubjectConversation(ctx, { type: 'reading', id: keep })
    const [plain] = await s
      .insert(aiConversation, { userId: who.userId, title: 'plain', modelKey: '' })
      .returning({ id: aiConversation.id })
    // 用户把其中一段追问归档：归档列表同样不能再出现
    await s.update(aiConversation, { archived: true }, eq(aiConversation.id, followUps[1] ?? ''))

    const listed = (archived: boolean) =>
      s
        .select(aiConversation, {
          fields: { id: aiConversation.id },
          where: and(
            eq(aiConversation.userId, who.userId),
            eq(aiConversation.archived, archived),
            listedConversation(),
          ) as SQL,
        })
        .orderBy(desc(aiConversation.id))
        .then((rows) => rows.map((row) => row.id))
    expect(await listed(false)).toEqual(
      expect.arrayContaining([followUps[0], otherFollowUp, plain?.id]),
    )
    expect(await listed(true)).toEqual([followUps[1]])

    const ledger = () =>
      sql`select id, delta, type, ref_type, ref_id from credit_ledger
        where workspace_id = ${who.workspaceId} order by id`
    const ledgerBefore = await ledger()
    const balanceBefore = await getCreditBalance(db, who.workspaceId)

    expect(await deleteReadingWithContent(db, who.workspaceId, id)).toBe(true)

    const rows = await sql<{ role: string; parts: unknown[]; title: string; archived: boolean }[]>`
      select m.role, m.parts, c.title, c.archived from ai_message m
      join ai_conversation c on c.id = m.conversation_id
      where c.id in ${sql(followUps)}`
    // 两段对话各有 system（报告上下文）、问题、回复三条消息
    expect(rows).toHaveLength(6)
    for (const row of rows) expect(row).toMatchObject({ parts: [], title: '', archived: true })
    expect(
      await sql`select 1 from ai_message_feedback where workspace_id = ${who.workspaceId}`,
    ).toHaveLength(0)
    const active = await listed(false)
    const archived = await listed(true)
    for (const conversationId of followUps) {
      expect(active).not.toContain(conversationId)
      expect(archived).not.toContain(conversationId)
    }
    expect(active).toEqual(expect.arrayContaining([otherFollowUp, plain?.id]))
    const [kept] = await sql<{ parts: { text: string }[] }[]>`
      select parts from ai_message where conversation_id = ${otherFollowUp} and role = 'system'`
    expect(kept?.parts[0]?.text).toContain('[context type=reading')
    // 积分流水与余额保持不变，便于对账
    expect(await ledger()).toEqual(ledgerBefore)
    expect(await getCreditBalance(db, who.workspaceId)).toEqual(balanceBefore)
  })

  it('删除账号的步骤清除个人空间的报告、AI 正文与订阅记录', async () => {
    const who = await member(100)
    await generated(who)
    await sql`insert into newsletter_subscriber (id, email, site, confirm_token) values (${newId()}, ${who.email.toUpperCase()}, 'west', ${newId()})`
    await sql.begin((tx) =>
      workspaceContentDeletionStep.execute?.(
        { actorUserId: who.userId, workspaceIds: [who.workspaceId], db },
        tx,
      ),
    )
    expect(await readings(who.workspaceId)).toEqual([])
    expect((await conversationParts(who.workspaceId)).every((row) => row.parts.length === 0)).toBe(
      true,
    )
    expect(
      await sql`select 1 from newsletter_subscriber where lower(email) = lower(${who.email})`,
    ).toHaveLength(0)
  })
})

describe('其余详批类型（tasks.md 2.4）', () => {
  const cases = [
    // 上方固定紫微命盘只有一宫且没有大限 / 流年（iztro 在 workers 池不可用），撑不起 v4 的 annual 数据档；
    // 此处经运行时设置选仍登记的 v2 验证生成链路，v4 数据档由 catalog.test.ts / prompt-v4.test.ts 对照真实引擎验证
    {
      kind: 'ziwei-full',
      locale: 'zh-Hant',
      site: 'east',
      input: BIRTH,
      promptVersion: 'ziwei-full.v2',
    },
    {
      kind: 'saju-compat',
      locale: 'ko',
      site: 'east',
      input: {
        a: { ...BIRTH, location: { city: 'seoul' } },
        b: { ...BIRTH, year: 1988, gender: 'male', location: { city: 'busan' } },
      },
    },
    {
      kind: 'numerology-full',
      locale: 'en',
      site: 'west',
      input: { year: 1987, month: 11, day: 29, name: 'Ada' },
    },
    {
      kind: 'tarot-spread',
      locale: 'ko',
      site: 'east',
      input: { reading: 'three-card:major-00,major-01r,major-02', question: '이직' },
    },
  ] as const

  for (const item of cases)
    it(`${item.kind}（${item.locale}）：复算后生成，按章节保存并结算`, async () => {
      const promptVersion = 'promptVersion' in item ? item.promptVersion : undefined
      const definition = readingDefinition(item.kind, item.locale, { promptVersion })
      if (!definition) throw new Error(`${item.kind} missing`)
      const report = definition.prompt.sections
        .map((title) => `## ${title}\n\n${title} …`)
        .join('\n\n')
      const who = await member(100)
      const modelKey = await textModel()
      const model = reportModel(report)
      const run = deps(
        model,
        modelKey,
        promptVersion ? { [`readings.${item.kind}.promptVersion`]: promptVersion } : {},
      )
      const response = await post(
        who,
        { kind: item.kind, input: item.input, locale: item.locale, site: item.site },
        run.deps,
      )
      expect(response.status).toBe(200)
      const readingId = response.headers.get('x-reading-id')
      await response.text()
      await run.settled()
      const prompt = JSON.stringify(model.doStreamCalls[0]?.prompt ?? [])
      expect(prompt).toContain(definition.prompt.system.slice(0, 20))

      expect((await getCreditBalance(db, who.workspaceId)).available).toBe(0)
      const [saved] = await readings(who.workspaceId)
      expect(saved).toMatchObject({ id: readingId, status: 'ready' })
      expect(saved?.content.startsWith(`> ${definition.disclaimer}`)).toBe(true)
      for (const title of definition.prompt.sections)
        expect(saved?.content).toContain(`## ${title}`)
      if (definition.healthSection)
        expect(saved?.content).toContain(definition.healthSection.notice)
      const [row] = await sql<{ prompt_version: string; locale: string; kind: string }[]>`
        select prompt_version, locale, kind from reading where id = ${readingId}`
      expect(row).toEqual({
        prompt_version: definition.prompt.version,
        locale: item.locale,
        kind: item.kind,
      })
      expect(run.sent).toHaveLength(1)
    })

  it('natal-full（en，波次 B 开放）：不写设置行即可购买，按代码默认积分预扣并结算，星盘由服务端复算', async () => {
    const definition = readingDefinition('natal-full', 'en')
    if (!definition) throw new Error('natal-full missing')
    const report = definition.prompt.sections
      .map((title) => `## ${title}\n\n${title} …`)
      .join('\n\n')
    const credits = settingDefaults['readings.natal-full.credits']
    const who = await member(credits)
    const modelKey = await textModel()
    const model = reportModel(report)
    // 开关与积分都不覆盖：取代码默认值（生产不写设置行）；只有模型 key 由测试注入
    const run = deps(model, modelKey, { 'readings.natal-full.credits': undefined })
    expect(settingDefaults['readings.natal-full.enabled']).toBe(true)
    const response = await post(
      who,
      {
        kind: 'natal-full',
        input: {
          year: 1990,
          month: 5,
          day: 15,
          hour: 10,
          minute: 30,
          latitude: 38.7167,
          longitude: -9.1333,
          timeZone: 'Europe/Lisbon',
          houseSystem: 'placidus',
          // 篡改的客户端结果：服务端只收出生资料，复算时丢弃
          chart: { bigThree: { sun: 'Tampered', moon: 'Tampered', rising: 'Tampered' } },
        },
        locale: 'en',
        site: 'west',
      },
      run.deps,
    )
    expect(response.status).toBe(200)
    const readingId = response.headers.get('x-reading-id')
    await response.text()
    await run.settled()

    const prompt = JSON.stringify(model.doStreamCalls[0]?.prompt ?? [])
    expect(prompt).toContain(definition.prompt.system.slice(0, 20))
    // 复算结果：Taurus 太阳、Capricorn 月亮、Cancer 上升（与 natal-chart.test.ts 同一出生资料）
    expect(prompt).toContain('Cancer')
    expect(prompt).not.toContain('Tampered')
    expect((await getCreditBalance(db, who.workspaceId)).available).toBe(0)
    expect(await holds(who.workspaceId)).toEqual([
      { status: 'captured', amount: credits, captured_amount: credits },
    ])
    const [saved] = await readings(who.workspaceId)
    expect(saved).toMatchObject({ id: readingId, status: 'ready', credits })
    expect(saved?.content.startsWith(`> ${definition.disclaimer}`)).toBe(true)
    const [row] = await sql<{ prompt_version: string; input: unknown; engine_version: string }[]>`
      select prompt_version, input, engine_version from reading where id = ${readingId}`
    expect(row?.prompt_version).toBe('natal-full.v2')
    expect(JSON.stringify(row?.input)).not.toContain('Tampered')
    expect(row?.engine_version).toBeTruthy()
  })

  describe('annual-east：结算前核对十二个流月小节（annual-report-2027「月份一致」）', () => {
    const definition = readingDefinition('annual-east', 'zh-Hant')
    if (!definition) throw new Error('annual-east missing')
    const monthTitle = definition.prompt.sections[ANNUAL_MONTHS_SECTION_INDEX] as string
    const headings = yearMonths(ANNUAL_REPORT_YEAR).map((m, i) => monthHeading('zh-Hant', m, i))
    const BODY = '這個月的天干十神與地支本氣都屬喜用，宜把握節奏推進手上的計畫。'
    const report = (months: readonly string[], extra = '', body = BODY) =>
      definition.prompt.sections
        .map((title) =>
          title === monthTitle
            ? `## ${title}\n\n${months.map((h) => `### ${h}\n\n${body}${extra}`).join('\n\n')}`
            : `## ${title}\n\n${title} …`,
        )
        .join('\n\n')
    // 不知道时辰：不排紫微（workers 池没有 iztro），也覆盖省略紫微块的写法
    const unlockAnnual = {
      kind: 'annual-east',
      input: { ...BIRTH, time: null },
      locale: 'zh-Hant',
      site: 'east',
    }
    const enabled = { 'readings.annual-east.enabled': true }

    // 结算只核对结构；正文月份配错只在评测与 warn 日志里报，不退款
    it.each([
      ['配对正确', '7月（丁未月）宜放慢。'],
      ['正文把公历月配错流月', '7月是戊申月。'],
    ])('十二节齐全、%s：结算并保存', async (_label, extra) => {
      const who = await member(100)
      const run = deps(reportModel(report(headings, extra)), await textModel(), enabled)
      const response = await post(who, unlockAnnual, run.deps)
      expect(response.status).toBe(200)
      await response.text()
      await run.settled()
      expect((await getCreditBalance(db, who.workspaceId)).available).toBe(0)
      const [saved] = await readings(who.workspaceId)
      expect(saved).toMatchObject({ status: 'ready' })
      expect(saved?.content).toContain(`### ${headings[11]}`)
    })

    const warnings = async (run: () => Promise<void>) => {
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        await run()
        return spy.mock.calls.map((call) => String(call[0]))
      } finally {
        spy.mockRestore()
      }
    }

    it('生成后的正文检查出错：报告照常保存交付，只记一条 warn', async () => {
      const who = await member(100)
      annualTextCheck.fail = true
      try {
        const lines = await warnings(async () => {
          const run = deps(reportModel(report(headings)), await textModel(), enabled)
          const response = await post(who, unlockAnnual, run.deps)
          await response.text()
          await run.settled()
        })
        expect(lines.some((line) => line.includes('readings.annual_text_check_failed'))).toBe(true)
      } finally {
        annualTextCheck.fail = false
      }
      expect((await getCreditBalance(db, who.workspaceId)).available).toBe(0)
      const [saved] = await readings(who.workspaceId)
      expect(saved).toMatchObject({ status: 'ready' })
      expect(saved?.content).toContain(`### ${headings[11]}`)
    })

    it('正文检查的 warn 日志只有检查名与数量，不含报告正文', async () => {
      const who = await member(100)
      // 候选字样与配错的流月各命中一次检查；句子本身不应出现在日志里
      const extra = '7月是戊申月，屬於順暢月候選。'
      const lines = await warnings(async () => {
        const run = deps(reportModel(report(headings, extra)), await textModel(), enabled)
        const response = await post(who, unlockAnnual, run.deps)
        await response.text()
        await run.settled()
      })
      const textIssues = lines.filter((line) => line.includes('readings.annual_text_issues'))
      const pairs = lines.filter((line) => line.includes('readings.annual_month_pairs'))
      expect(textIssues).toHaveLength(1)
      expect(textIssues[0]).toContain('candidateWord')
      expect(pairs).toHaveLength(1)
      for (const line of [...textIssues, ...pairs]) {
        for (const fragment of ['候選', '戊申', '順暢月', BODY.slice(0, 8)])
          expect(line).not.toContain(fragment)
      }
    })

    it.each([
      ['缺一个流月小节', report(headings.slice(0, 11))],
      ['流月顺序颠倒', report([headings[1], headings[0], ...headings.slice(2)] as string[])],
      ['标题另加旁注', report(headings.map((h, i) => (i === 5 ? `${h}（實為戊申月）` : h)))],
      ['每节没有正文', report(headings, '', '')],
    ])('%s：预扣全额退回，报告标记失败', async (_label, text) => {
      const who = await member(100)
      const run = deps(reportModel(text), await textModel(), enabled)
      const response = await post(who, unlockAnnual, run.deps)
      await response.text()
      await run.settled()
      expect((await getCreditBalance(db, who.workspaceId)).available).toBe(100)
      expect(await holds(who.workspaceId)).toEqual([
        { status: 'released', amount: 100, captured_amount: 0 },
      ])
      expect((await readings(who.workspaceId)).map((r) => r.status)).toEqual(['failed'])
      expect(run.sent).toEqual([])
    })
  })

  describe('annual-west：结算前核对十二个个人月小节（annual-report-2027 7.2）', () => {
    const definition = readingDefinition('annual-west', 'en')
    if (!definition) throw new Error('annual-west missing')
    const unlockWest = {
      kind: 'annual-west',
      input: { year: 1990, month: 5, day: 15 },
      locale: 'en',
      site: 'west',
    }
    // 小标题由复算数据给出（不写死界面文字）；与接口复算用同一份输入
    const headings = westMonthHeadings(definition.recompute(unlockWest.input, new Date()).result)
    const monthTitle = definition.prompt.sections[ANNUAL_WEST_MONTHS_SECTION_INDEX] as string
    const report = (months: readonly string[]) =>
      definition.prompt.sections
        .map((title) =>
          title === monthTitle
            ? `## ${title}\n\n${months.map((h) => `### ${h}\n\nA steady month for review.`).join('\n\n')}`
            : `## ${title}\n\n${title} …`,
        )
        .join('\n\n')
    const enabled = { 'readings.annual-west.enabled': true }

    it('十二节齐全：结算并保存', async () => {
      expect(headings).toHaveLength(12)
      const who = await member(100)
      const run = deps(reportModel(report(headings)), await textModel(), enabled)
      const response = await post(who, unlockWest, run.deps)
      expect(response.status).toBe(200)
      await response.text()
      await run.settled()
      expect((await getCreditBalance(db, who.workspaceId)).available).toBe(0)
      const [saved] = await readings(who.workspaceId)
      expect(saved).toMatchObject({ status: 'ready' })
      expect(saved?.content).toContain(`### ${headings[11]}`)
    })

    it('正文检查（主数写法、水逆起止、分号）的 warn 日志只有检查名与数量，不含报告正文', async () => {
      const who = await member(100)
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      let lines: string[]
      try {
        // 样例生日的个人年是主数 22：「Personal Year 22/4」命中主数写法检查，分号命中逐月段落检查
        const text = report(headings).replace(
          'A steady month for review.',
          'A steady month in Personal Year 22/4; review helps.',
        )
        const run = deps(reportModel(text), await textModel(), enabled)
        const response = await post(who, unlockWest, run.deps)
        await response.text()
        await run.settled()
        lines = spy.mock.calls.map((call) => String(call[0]))
      } finally {
        spy.mockRestore()
      }
      const issues = lines.filter((line) => line.includes('readings.annual_west_text_issues'))
      expect(issues).toHaveLength(1)
      expect(issues[0]).toContain('masterNumber')
      expect(issues[0]).toContain('monthParagraphs')
      for (const fragment of ['Personal Year 22/4', 'steady month'])
        expect(issues[0]).not.toContain(fragment)
      const [saved] = await readings(who.workspaceId)
      expect(saved).toMatchObject({ status: 'ready' })
    })

    it('缺一个个人月小节：预扣全额退回，报告标记失败', async () => {
      const who = await member(100)
      const run = deps(reportModel(report(headings.slice(0, 11))), await textModel(), enabled)
      const response = await post(who, unlockWest, run.deps)
      await response.text()
      await run.settled()
      expect((await getCreditBalance(db, who.workspaceId)).available).toBe(100)
      expect((await readings(who.workspaceId)).map((r) => r.status)).toEqual(['failed'])
    })
  })

  it('塔罗：牌义来自服务端，问题作为数据传给模型；单张牌阵返回 400', async () => {
    const who = await member(100)
    const modelKey = await textModel()
    const model = reportModel('## Overview\n\nok')
    const run = deps(model, modelKey)
    const body = {
      kind: 'tarot-spread',
      input: { reading: 'three-card:major-00,major-01r,major-02', meaning: 'fake' },
      locale: 'en',
      site: 'west',
    }
    const response = await post(who, body, run.deps)
    await response.text()
    await run.settled()
    const prompt = JSON.stringify(model.doStreamCalls[0]?.prompt ?? [])
    expect(prompt).toContain('The Fool')
    expect(prompt).not.toContain('fake')
    const single = await post(
      who,
      { ...body, input: { reading: 'daily:major-00' } },
      deps(reportModel('x'), modelKey).deps,
    )
    expect(single.status).toBe(400)
    // 塔罗报告语言须与站点一致
    expect((await post(who, { ...body, site: 'east' }, run.deps)).status).toBe(400)
  })
})

describe('详批运行时设置', () => {
  it('后台修改后清除缓存，前台读取到新值，并按类型审计新旧值', async () => {
    const admin = { id: newId() }
    const modelKey = await textModel()
    const original = await db
      .select()
      .from(setting)
      .where(inArray(setting.key, READING_SETTING_KEYS))
    const cached = new Map<string, string>()
    const cache = {
      get: async (key: string) => cached.get(key) ?? null,
      put: async (key: string, value: string) => {
        cached.set(key, value)
      },
      delete: async (key: string) => {
        cached.delete(key)
      },
    }
    const ctx = { store: dbSettingStore(db), cache }
    try {
      await db.insert(user).values({
        site: 'west',
        ...admin,
        name: 'Readings admin',
        email: `${admin.id}@readings-settings.test`,
        role: 'admin',
      })
      // 改动单价需要重新验证（actions.registry.ts setting.readings.update）
      const session = await stepUpSession(db, admin.id)
      const before = await readingConfig(ctx, 'tarot-spread')
      const input = readingSettingsInput.parse({
        readings: [
          {
            kind: 'bazi-full',
            enabled: true,
            credits: 120,
            modelKey: ` ${modelKey} `,
            promptVersion: 'bazi-full.v3',
          },
          { kind: 'tarot-spread', enabled: false, credits: 80, modelKey: '' },
        ],
      })
      await runAdminAction(
        { db, admin, ip: '203.0.113.20', session },
        { name: 'setting.readings.update', input },
        (scope) => writeReadingSettings(scope, input),
      )
      // 校验失败的写入：判定输入为空（不改单价），只验证写入校验
      const readingsAction = {
        name: 'setting.readings.update' as const,
        input: { readings: [] },
      }
      // 缓存未清除前仍是旧值
      expect(await readingConfig(ctx, 'tarot-spread')).toEqual(before)
      await invalidateReadingSettings(cache)
      expect(await readingConfig(ctx, 'bazi-full')).toEqual({
        enabled: true,
        credits: 120,
        modelKey,
        promptVersion: 'bazi-full.v3',
      })
      // 清空单独选定的模型后沿用同站（或其他）详批已选的模型
      expect(await readingConfig(ctx, 'tarot-spread')).toMatchObject({
        enabled: false,
        credits: 80,
        promptVersion: '',
      })
      expect((await readingConfig(ctx, 'tarot-spread')).modelKey).not.toBe('')
      const records = await db.select().from(auditLog).where(eq(auditLog.actorUserId, admin.id))
      expect(records.map((r) => r.targetId).sort()).toEqual([
        'readings.bazi-full',
        'readings.tarot-spread',
      ])
      expect(records.find((r) => r.targetId === 'readings.tarot-spread')?.meta).toMatchObject({
        changes: {
          'readings.tarot-spread.enabled': { oldValue: before.enabled, newValue: false },
        },
      })

      await expect(
        runAdminAction({ db, admin, session }, readingsAction, (scope) =>
          writeReadingSettings(
            scope,
            readingSettingsInput.parse({
              readings: [{ kind: 'saju-full', enabled: true, credits: 100, modelKey: 'missing' }],
            }),
          ),
        ),
      ).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
      await expect(
        runAdminAction({ db, admin, session }, readingsAction, (scope) =>
          writeReadingSettings(
            scope,
            readingSettingsInput.parse({
              readings: [
                {
                  kind: 'saju-full',
                  enabled: true,
                  credits: 100,
                  modelKey: '',
                  promptVersion: 'saju-full.v99',
                },
              ],
            }),
          ),
        ),
      ).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
      expect(
        readingSettingsInput.safeParse({
          readings: [{ kind: 'saju-full', enabled: true, credits: 0, modelKey: '' }],
        }).success,
      ).toBe(false)
    } finally {
      await db.delete(setting).where(inArray(setting.key, READING_SETTING_KEYS))
      if (original.length) await db.insert(setting).values(original)
      await createAdminTestDb('migrator').delete(auditLog).where(eq(auditLog.actorUserId, admin.id))
      await deleteStepUpSessions(db)
      await db.delete(user).where(eq(user.id, admin.id))
    }
  })

  it('只有改动详批单价才要求重新验证', async () => {
    const admin = { id: newId() }
    const original = await db
      .select()
      .from(setting)
      .where(inArray(setting.key, READING_SETTING_KEYS))
    try {
      await db.insert(user).values({
        site: 'west',
        ...admin,
        name: 'Readings step-up admin',
        email: `${admin.id}@readings-step-up.test`,
        role: 'admin',
      })
      const ctx = { store: dbSettingStore(db) }
      const credits = await getSetting(ctx, 'readings.bazi-full.credits')
      const row = (patch: { credits: number; enabled: boolean }) =>
        readingSettingsInput.parse({
          readings: [{ kind: 'bazi-full', modelKey: '', ...patch }],
        })
      // 单价不变（只改启停）：没有重新验证的会话也可保存
      const toggle = row({ credits, enabled: false })
      await runAdminAction(
        { db, admin },
        { name: 'setting.readings.update', input: toggle },
        (scope) => writeReadingSettings(scope, toggle),
      )
      // 改单价：未重新验证时拒绝，且不写入
      const price = row({ credits: credits + 1, enabled: false })
      await expect(
        runAdminAction({ db, admin }, { name: 'setting.readings.update', input: price }, (scope) =>
          writeReadingSettings(scope, price),
        ),
      ).rejects.toMatchObject({ code: 'STEP_UP_REQUIRED' })
      expect(await getSetting(ctx, 'readings.bazi-full.credits')).toBe(credits)
    } finally {
      await db.delete(setting).where(inArray(setting.key, READING_SETTING_KEYS))
      if (original.length) await db.insert(setting).values(original)
      await createAdminTestDb('migrator').delete(auditLog).where(eq(auditLog.actorUserId, admin.id))
      await db.delete(user).where(eq(user.id, admin.id))
    }
  })

  it('每种详批都有设置项', () => {
    for (const kind of READING_KINDS)
      expect(settingDefaults[`readings.${kind}.credits`]).toBeGreaterThan(0)
  })
})
