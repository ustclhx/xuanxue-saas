import { aiReferrer } from '@xuanxue/shared/ai-referrer'
import { FIRST_TOUCH_COOKIE, parseFirstTouch, readCookie } from '@xuanxue/shared/analytics'
import { log } from '@xuanxue/shared/log'
import { z } from 'zod'
import { getWebRuntime, type WebRuntime } from '../../server/runtime.ts'
import { templateConfig } from '../../server/template-config.ts'
import { releasedSiteLocales } from '../i18n/rollout.ts'
import { AI_PROMPT_MAX_LENGTH } from './limits.ts'
import { scrubPrompt } from './scrub.ts'
import { saveAiPrompt } from './service.ts'

const MAX_BODY_BYTES = 4 * 1024
const BUSY_RETRY_SECONDS = 5

type AiPromptRuntime = Pick<WebRuntime, 'site' | 'db' | 'rateLimiter' | 'requestMeta'>

const respond = (status: number, code: string, retryAfter?: number) =>
  Response.json(
    { error: { code } },
    {
      status,
      headers: {
        'cache-control': 'no-store',
        ...(retryAfter !== undefined && { 'retry-after': String(retryAfter) }),
      },
    },
  )

/** 按实际读到的字节数限长（Content-Length 可以缺失或不实）；超出时返回 null */
async function readBody(request: Request): Promise<string | null> {
  const reader = request.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  return new Blob(chunks as Uint8Array<ArrayBuffer>[]).text()
}

/** 去掉控制字符与不成对的代理字符，换行保留、制表符换成空格 */
const cleanPrompt = (value: string) =>
  value
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/(?!\n)[\p{Cc}\p{Cs}]/gu, '')
    .trim()

const bodySchema = z.object({
  prompt: z
    .string()
    .transform(cleanPrompt)
    .refine((text) => /[^\s\p{Cf}]/u.test(text) && [...text].length <= AI_PROMPT_MAX_LENGTH),
  locale: z
    .string()
    .refine((locale) =>
      (releasedSiteLocales('east', templateConfig) as readonly string[]).includes(locale),
    ),
})

const secondsToUtcMidnight = (now = Date.now()) =>
  Math.ceil((86_400_000 - (now % 86_400_000)) / 1000)

/**
 * `POST /api/ai-prompt`（openspec add-ai-referral-question）：东方站 AI 引荐访客自愿填写的提问。
 * 来源与落地页只从首触 Cookie 重新解析（parseFirstTouch 已过 analyticsPath），不收客户端自报。
 */
export async function submitAiPrompt(
  request: Request,
  runtime: AiPromptRuntime = getWebRuntime(),
): Promise<Response> {
  if (runtime.site !== 'east') return respond(404, 'NOT_FOUND')
  if (request.headers.get('origin') !== new URL(request.url).origin)
    return respond(403, 'FORBIDDEN_ORIGIN')
  const touch = parseFirstTouch(readCookie(request.headers.get('cookie'), FIRST_TOUCH_COOKIE))
  const source = aiReferrer(touch)
  if (!touch || !source) return respond(400, 'NOT_REFERRED')
  const ip = runtime.requestMeta.clientIp ?? 'unknown'
  if (!(await runtime.rateLimiter.limit('auth', `ai-prompt:ip:${ip}`)).success)
    return respond(429, 'RATE_LIMITED', 60)

  let json: unknown
  try {
    json = JSON.parse((await readBody(request)) ?? '')
  } catch {
    return respond(400, 'INVALID_INPUT')
  }
  const input = bodySchema.safeParse(json)
  if (!input.success) return respond(400, 'INVALID_INPUT')

  try {
    const saved = await saveAiPrompt(runtime.db, {
      site: runtime.site,
      source,
      // 替换成 [email] 之类的标记可能变长
      prompt: [...scrubPrompt(input.data.prompt)].slice(0, AI_PROMPT_MAX_LENGTH).join(''),
      landingPath: touch.landingPath,
      locale: input.data.locale,
    })
    if (saved === 'full') {
      log.warn('ai_prompt.daily_cap_reached')
      return respond(429, 'DAILY_CAP_REACHED', secondsToUtcMidnight())
    }
    if (saved === 'busy') {
      log.warn('ai_prompt.busy')
      return respond(429, 'BUSY', BUSY_RETRY_SECONDS)
    }
  } catch {
    // 数据库错误的消息里带着语句参数（提问原文），不能交给通用错误处理记日志
    log.error('ai_prompt.save_failed', { code: 'SAVE_FAILED' })
    return respond(500, 'SAVE_FAILED')
  }
  return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } })
}
