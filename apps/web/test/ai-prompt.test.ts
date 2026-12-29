import {
  AI_PROMPT_CLEANUP_CAP,
  aiPromptAnswer,
  aiPromptCutoff,
  cleanupAiPromptAnswers,
} from '@xuanxue/db'
import { newId } from '@xuanxue/shared'
import { captureFirstTouch, encodeFirstTouch, FIRST_TOUCH_COOKIE } from '@xuanxue/shared/analytics'
import { and, eq, gte, inArray, like, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { submitAiPrompt } from '../src/features/ai-prompt/http.ts'
import {
  AI_PROMPT_DAILY_CAP,
  aiPromptSearchSchema,
  listAiPrompts,
  saveAiPrompt,
} from '../src/features/ai-prompt/service.ts'
import { createAdminTestDb } from './admin-test-resources.ts'

vi.mock('@tanstack/react-start', () => ({
  createMiddleware: () => ({ server: () => ({}) }),
  createServerOnlyFn: (fn: unknown) => fn,
}))

const db = createAdminTestDb()
const fixture = newId()
// 不能整段是 UUID：首触记录会把它当资源 ID 换成 :id
const landingPath = `/zh-hant/t-${fixture}`
const ORIGIN = 'https://ganjiday.com'
const limit = vi.fn(async (_policy: string, _key: string) => ({ success: true }))
const runtime = (overrides: object = {}) =>
  ({
    site: 'east',
    db,
    rateLimiter: { limit },
    requestMeta: { requestId: fixture, clientIp: '203.0.113.9' },
    ...overrides,
  }) as unknown as NonNullable<Parameters<typeof submitAiPrompt>[1]>

const cookie = (source: string) =>
  `other=1; ${FIRST_TOUCH_COOKIE}=${encodeFirstTouch(
    captureFirstTouch({ url: new URL(`${ORIGIN}${landingPath}?utm_source=${source}`) }),
  )}`

function request(
  body: unknown = { prompt: '我想看八字', locale: 'zh-Hant' },
  headers: Record<string, string | undefined> = {},
) {
  const all = { origin: ORIGIN, cookie: cookie('chatgpt.com'), ...headers }
  return new Request(`${ORIGIN}/api/ai-prompt`, {
    method: 'POST',
    headers: Object.fromEntries(
      Object.entries(all).filter(([, value]) => value !== undefined),
    ) as Record<string, string>,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}
const outcome = async (response: Response) => ({
  status: response.status,
  code: ((await response.json()) as { error?: { code: string } }).error?.code,
})
const saved = () =>
  db.select().from(aiPromptAnswer).where(eq(aiPromptAnswer.landingPath, landingPath))

afterEach(async () => {
  vi.restoreAllMocks()
  limit.mockReset().mockResolvedValue({ success: true })
  await db.delete(aiPromptAnswer).where(like(aiPromptAnswer.landingPath, `%${fixture}%`))
})

describe('POST /api/ai-prompt', () => {
  it('存下清洗后的提问；来源、落地页取自首触 Cookie，客户端多报的字段不收', async () => {
    const response = await submitAiPrompt(
      request({
        prompt: '  1990-05-15 14:30 生\r\n寄 me@example.com 或 0912-345-678 ',
        locale: 'zh-Hant',
        source: 'claude',
        landingPath: '/fake',
      }),
      runtime(),
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(await saved()).toEqual([
      {
        id: expect.any(String),
        site: 'east',
        source: 'chatgpt',
        prompt: '1990-05-15 14:30 生\n寄 [email] 或 [phone]',
        landingPath,
        locale: 'zh-Hant',
        createdAt: expect.any(Date),
      },
    ])
    expect(limit).toHaveBeenCalledWith('auth', 'ai-prompt:ip:203.0.113.9')
  })

  it('西方站先回 404：不看来源、不占限流、不碰数据库', async () => {
    const response = await submitAiPrompt(
      request(undefined, { origin: 'https://evil.example' }),
      runtime({ site: 'west', db: null }),
    )
    expect(await outcome(response)).toEqual({ status: 404, code: 'NOT_FOUND' })
    expect(limit).not.toHaveBeenCalled()
  })

  it.each([
    ['别站来源', { origin: 'https://evil.example' }, 403, 'FORBIDDEN_ORIGIN'],
    ['没有 Origin', { origin: undefined }, 403, 'FORBIDDEN_ORIGIN'],
    ['没有首触 Cookie', { cookie: undefined }, 400, 'NOT_REFERRED'],
    ['首触 Cookie 损坏', { cookie: `${FIRST_TOUCH_COOKIE}=%7Bbad` }, 400, 'NOT_REFERRED'],
    ['不是 AI 来源', { cookie: cookie('google.com') }, 400, 'NOT_REFERRED'],
    ['形似域名', { cookie: cookie('notchatgpt.com') }, 400, 'NOT_REFERRED'],
  ] as const)('%s', async (_name, headers, status, code) => {
    expect(await outcome(await submitAiPrompt(request(undefined, headers), runtime()))).toEqual({
      status,
      code,
    })
    expect(await saved()).toEqual([])
  })

  it.each([
    ['不是 JSON', '{'],
    ['空白', { prompt: ' \n ', locale: 'zh-Hant' }],
    ['只有零宽字符', { prompt: '\u200b\u200d', locale: 'zh-Hant' }],
    ['501 字', { prompt: '字'.repeat(501), locale: 'zh-Hant' }],
    ['未发布的语言', { prompt: '你好', locale: 'es' }],
    ['缺语言', { prompt: '你好' }],
  ])('输入不合法：%s', async (_name, body) => {
    expect(await outcome(await submitAiPrompt(request(body), runtime()))).toEqual({
      status: 400,
      code: 'INVALID_INPUT',
    })
    expect(await saved()).toEqual([])
  })

  it('500 字（含增补平面字符）可以存；遮蔽标记把文字撑长时仍不超过表约束', async () => {
    for (const prompt of ['𠮷'.repeat(500), `${'a@b.co '.repeat(71)}`]) {
      const response = await submitAiPrompt(request({ prompt, locale: 'ja' }), runtime())
      expect(response.status).toBe(200)
    }
    expect((await saved()).every(({ prompt }) => [...prompt].length <= 500)).toBe(true)
  })

  it('请求体按实读字节限长，不信 Content-Length', async () => {
    const chunk = new TextEncoder().encode(' '.repeat(1024))
    let sent = 0
    const body = new ReadableStream({
      pull(controller) {
        sent += 1
        if (sent > 50) controller.close()
        else controller.enqueue(chunk)
      },
    })
    const oversized = new Request(`${ORIGIN}/api/ai-prompt`, {
      method: 'POST',
      headers: { origin: ORIGIN, cookie: cookie('chatgpt.com'), 'content-length': '10' },
      body,
      duplex: 'half',
    } as RequestInit)
    expect(await outcome(await submitAiPrompt(oversized, runtime()))).toEqual({
      status: 400,
      code: 'INVALID_INPUT',
    })
    // 超限就停，不读完整个请求体
    expect(sent).toBeLessThan(10)
  })

  it('限流返回 429 与 Retry-After', async () => {
    limit.mockResolvedValue({ success: false })
    const response = await submitAiPrompt(request(), runtime())
    expect(response.headers.get('retry-after')).toBe('60')
    expect(await outcome(response)).toEqual({ status: 429, code: 'RATE_LIMITED' })
    expect(await saved()).toEqual([])
  })

  it('当日已满返回 429，到 UTC 次日才让重试', async () => {
    const [today] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(aiPromptAnswer)
      .where(gte(aiPromptAnswer.createdAt, sql`date_trunc('day', now(), 'UTC')`))
    await db.insert(aiPromptAnswer).values(
      Array.from({ length: AI_PROMPT_DAILY_CAP - (today?.count ?? 0) }, () => ({
        site: 'east' as const,
        source: 'chatgpt' as const,
        prompt: 'x',
        landingPath,
        locale: 'en',
      })),
    )
    const response = await submitAiPrompt(request(), runtime())
    const retry = Number(response.headers.get('retry-after'))
    expect(retry).toBeGreaterThan(0)
    expect(retry).toBeLessThanOrEqual(86_400)
    expect(await outcome(response)).toEqual({ status: 429, code: 'DAILY_CAP_REACHED' })
  })

  /** 另一个连接占着每日计数的锁，直到调用返回的函数 */
  async function holdLock() {
    const other = createAdminTestDb()
    let release = () => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    let done: Promise<unknown> = Promise.resolve()
    await new Promise<void>((locked, failed) => {
      done = other
        .transaction(async (tx) => {
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended('ai-prompt-daily', 0))`,
          )
          locked()
          await released
        })
        .catch(failed)
    })
    return async () => {
      release()
      await done
    }
  }
  const within = <T>(promise: Promise<T>, ms: number) =>
    Promise.race([promise, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), ms))])

  it('别的提交占着锁时约 1 秒内返回可重试的 429，日志不带提问；放锁后能写入', async () => {
    const lines: string[] = []
    for (const level of ['log', 'info', 'warn', 'error'] as const)
      vi.spyOn(console, level).mockImplementation((...args) => {
        lines.push(JSON.stringify(args))
      })
    const release = await holdLock()
    try {
      const response = await within(
        submitAiPrompt(request({ prompt: '祕密提問', locale: 'zh-Hant' }), runtime()),
        3_000,
      )
      if (response === 'timeout') throw new Error('一直在等锁')
      expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0)
      expect(await outcome(response)).toEqual({ status: 429, code: 'BUSY' })
      expect(lines.join('\n')).toContain('ai_prompt.busy')
      expect(lines.join('\n')).not.toContain('祕密提問')
    } finally {
      await release()
    }
    expect(await saved()).toEqual([])
    expect((await submitAiPrompt(request(), runtime())).status).toBe(200)
    expect(await saved()).toHaveLength(1)
  })

  it('当日已满时不去等锁', async () => {
    const release = await holdLock()
    try {
      const { id: _id, ...input } = row({})
      const started = Date.now()
      expect(await within(saveAiPrompt(db, input, 0), 3_000)).toBe('full')
      expect(Date.now() - started).toBeLessThan(900)
    } finally {
      await release()
    }
  })

  it('数据库失败返回 500，日志只有错误码，不含提问、IP 与 Cookie', async () => {
    const lines: string[] = []
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, level).mockImplementation((...args) => {
        lines.push(JSON.stringify(args))
      })
    const response = await submitAiPrompt(
      request({ prompt: '祕密提問', locale: 'zh-Hant' }),
      runtime({
        db: {
          select: () => ({ from: () => ({ where: async () => [{ count: 0 }] }) }),
          // Drizzle 的语句错误在消息与 params 里都带参数原文
          transaction: async () => {
            throw Object.assign(new Error('Failed query: insert … params: 祕密提問'), {
              params: ['祕密提問', landingPath],
            })
          },
        },
      }),
    )
    expect(await outcome(response)).toEqual({ status: 500, code: 'SAVE_FAILED' })
    const output = lines.join('\n')
    expect(output).toContain('ai_prompt.save_failed')
    for (const secret of ['祕密提問', '203.0.113.9', fixture]) expect(output).not.toContain(secret)
  })
})

const row = ({ id = newId(), ...input }: Partial<typeof aiPromptAnswer.$inferInsert>) => ({
  id,
  site: 'east' as const,
  source: 'chatgpt' as const,
  prompt: 'x',
  landingPath,
  locale: 'en',
  ...input,
})

it('并发提交也不超过每日上限', async () => {
  const [today] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(aiPromptAnswer)
    .where(gte(aiPromptAnswer.createdAt, sql`date_trunc('day', now(), 'UTC')`))
  const { id: _id, ...input } = row({})
  const results = await Promise.all(
    Array.from({ length: 6 }, () =>
      saveAiPrompt(createAdminTestDb(), input, (today?.count ?? 0) + 2),
    ),
  )
  expect(results.filter((result) => result === 'saved')).toHaveLength(2)
  expect(await saved()).toHaveLength(2)
})

it('清理：只删满 12 个月的，先删最早的，每轮有上限', async () => {
  const day = 86_400_000
  const ago = (days: number, ms = 0) => new Date(Date.now() - days * day + ms)
  const yearAgo = aiPromptCutoff(new Date())
  const rows = [
    row({ createdAt: ago(500) }),
    row({ createdAt: ago(400) }),
    row({ createdAt: new Date(yearAgo.getTime() - 60_000) }),
    row({ createdAt: new Date(yearAgo.getTime() + 60_000) }),
    row({ createdAt: ago(1) }),
  ]
  const ids = rows.map(({ id }) => id)
  await db.insert(aiPromptAnswer).values(rows)
  const left = async () =>
    (
      await db
        .select({ id: aiPromptAnswer.id })
        .from(aiPromptAnswer)
        .where(inArray(aiPromptAnswer.id, ids))
    )
      .map(({ id }) => id)
      .sort((a, b) => ids.indexOf(a) - ids.indexOf(b))

  expect((await cleanupAiPromptAnswers(db, new Date(), { ids, cap: 1 })).deleted).toBe(1)
  expect(await left()).toEqual(ids.slice(1))
  // 应用时钟与数据库差太多时整轮不删
  expect((await cleanupAiPromptAnswers(db, ago(-400), { ids })).deleted).toBe(0)
  expect((await cleanupAiPromptAnswers(db, new Date(), { ids })).deleted).toBe(2)
  expect(await left()).toEqual(ids.slice(3))
  expect(AI_PROMPT_CLEANUP_CAP).toBeGreaterThan(AI_PROMPT_DAILY_CAP)
})

it.each([
  // [写入, 清理时刻, 是否删除]
  ['2027-03-01T04:00:00Z', '2028-03-01T03:00:00Z', false],
  ['2027-03-01T04:00:00Z', '2028-03-02T03:00:00Z', true],
  // 刚好满期限的那一刻不删，过了才删
  ['2027-03-01T03:00:00Z', '2028-03-01T03:00:00Z', false],
  // 闰日写入：次年没有 2 月 29 日，2 月 28 日整天都还没到期，3 月 1 日起到期
  ['2028-02-29T00:00:00Z', '2029-02-28T23:59:59Z', false],
  ['2028-02-29T04:00:00Z', '2029-02-28T03:00:00Z', false],
  ['2028-02-29T23:59:59Z', '2029-03-01T03:00:00Z', true],
  // 闰日运行：截止落在上一年 2 月 28 日
  ['2027-02-28T04:00:00Z', '2028-02-29T03:00:00Z', false],
  ['2027-02-28T02:00:00Z', '2028-02-29T03:00:00Z', true],
  ['2027-03-01T00:00:00Z', '2028-02-29T03:00:00Z', false],
])('清理按 UTC 日历月计满 12 个月：%s 写入，%s 清理 → 删除 %s', async (written, at, deleted) => {
  const target = row({ createdAt: new Date(written) })
  await db.insert(aiPromptAnswer).values(target)
  // 只替换探测到的数据库时钟，查询与删除照常落库
  const clock = new Proxy(db, {
    get: (real, key) =>
      key === 'execute'
        ? async () => [{ db_now: at, out_of_range: 0 }]
        : Reflect.get(real, key, real),
  })
  const result = await cleanupAiPromptAnswers(clock, new Date(at), { ids: [target.id] })
  expect(result).toMatchObject({ deleted: deleted ? 1 : 0, guard: { tripped: [] } })
})

it('列表：新的在前，总数与来源计数跟随同一组筛选，日期含首尾两天', async () => {
  const at = (value: string) => new Date(value)
  await db
    .insert(aiPromptAnswer)
    .values([
      row({ prompt: 'before', createdAt: at('2021-03-01T23:59:59Z') }),
      row({ prompt: 'first', createdAt: at('2021-03-02T00:00:00Z'), locale: 'ko' }),
      row({ prompt: 'second', createdAt: at('2021-03-03T12:00:00Z'), source: 'claude' }),
      row({ prompt: 'last', createdAt: at('2021-03-04T23:59:59Z') }),
      row({ prompt: 'after', createdAt: at('2021-03-05T00:00:00Z') }),
    ])
  const list = async (input: object) => {
    const result = await listAiPrompts(
      db,
      aiPromptSearchSchema.parse({ from: '2021-03-02', to: '2021-03-04', ...input }),
    )
    return { ...result, rows: result.rows.map(({ prompt }) => prompt) }
  }
  expect(await list({})).toEqual({
    rows: ['last', 'second', 'first'],
    total: 3,
    bySource: { chatgpt: 2, perplexity: 0, claude: 1 },
    hasMore: false,
  })
  expect(await list({ limit: 1, offset: 1 })).toMatchObject({
    rows: ['second'],
    total: 3,
    hasMore: true,
  })
  expect(await list({ source: 'chatgpt', locale: 'ko' })).toMatchObject({
    rows: ['first'],
    total: 1,
    bySource: { chatgpt: 1, claude: 0 },
  })
  await db
    .delete(aiPromptAnswer)
    .where(and(eq(aiPromptAnswer.landingPath, landingPath), eq(aiPromptAnswer.site, 'east')))
})
