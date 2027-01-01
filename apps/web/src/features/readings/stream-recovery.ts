import { isNotFound } from '@tanstack/react-router'
import type { Locale } from '../../paraglide/runtime.js'
import { isLoginRedirect, sessionEndMessage } from '../auth/session-end.ts'
import { getReading } from './readings.functions.ts'
import { checkReadingOffer } from './unlock-check.functions.ts'

/**
 * 生成中的流被切后台或断网打断后，按报告 id 找回保存的结果（unlock-card.tsx 使用）。
 * 服务端断流后照常写完、结算并保存，所以断流不代表失败，以保存的状态为准。
 */

/** 本页已开始生成的一份报告：账号、类型、语言与输入都固定，换了任何一样都不是这一份 */
export interface StartedReading {
  readonly id: string
  readonly slug: string
  readonly userId: string
  readonly kind: string
  readonly locale: string
  /** 类型、语言与输入（readingRequestKey） */
  readonly requestKey: string
  readonly emailed: boolean
  /** 登录回跳后自动生成：成功事件带 `entry=unlock` */
  readonly fromLogin: boolean
  /** 断开前已收到的正文 */
  text: string
  /** 已记过成功或失败：一份报告只记一次 */
  counted: boolean
}

export const readingRequestKey = (kind: string, locale: string, input: unknown) =>
  JSON.stringify([kind, locale, input])

export type SavedReading =
  | { readonly status: 'ready' | 'failed' | 'generating'; readonly content: string }
  /** 账号没有变，但报告不存在 */
  | { readonly status: 'missing' }
  /** 会话过期、换了账号或被封禁：不再等，显示这句提示 */
  | { readonly status: 'ended'; readonly message: string }
  /** 这一次没读到（网络还没恢复等），不算定论 */
  | { readonly status: 'unknown' }

/**
 * 断开后最多等多久，只计页面在前台的时间。生产近 60 天一份报告最长约 57 秒写完（事项 504，2027-01-01 查），
 * 取约两倍，断在刚开始生成时也等得到；再久多半是服务端出了问题，改为给出「去报告页查看」。
 * 误差：电脑在页面可见时直接休眠、浏览器没报告转入后台的，休眠时间也会计入，醒来后可能提前到上限。
 */
export const RECOVERY_LIMIT_MS = 120_000
export const RECOVERY_POLL_MS = 2_000
/** 单次读取的上限：刚回到前台时请求可能一直没有答复，到时取消它再读下一次 */
export const RECOVERY_READ_MS = 10_000

const UNKNOWN: SavedReading = { status: 'unknown' }

/** 等 `ms` 毫秒；取消时立即结束并清掉计时器 */
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const end = () => {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', end)
      resolve()
    }
    const timer = window.setTimeout(end, ms)
    signal.addEventListener('abort', end)
  })

async function read(
  reading: StartedReading,
  pageLocale: Locale,
  signal: AbortSignal,
): Promise<SavedReading> {
  const { slug, id, kind, locale, userId } = reading
  try {
    const { status, content } = await getReading({ data: { slug, id }, signal })
    return { status, content: content ?? '' }
  } catch (error) {
    const missing = isNotFound(error)
    // 已取消的读取晚到的 404 或登录跳转不再追加账号核对
    if (signal.aborted || (!missing && !isLoginRedirect(error))) return UNKNOWN
    // 换了账号时原账号的空间同样是 404，封禁在读取时也只表现为转登录页：用带账号的核对区分原因
    try {
      await checkReadingOffer({ data: { kind, locale, accountUserId: userId }, signal })
      return missing ? { status: 'missing' } : UNKNOWN
    } catch (reason) {
      const message = signal.aborted ? null : sessionEndMessage(reason, pageLocale)
      return message ? { status: 'ended', message } : UNKNOWN
    }
  }
}

/** 读一次保存的状态；到 `limit` 或 `signal` 取消时中止请求，按没读到处理 */
export async function lookupReading(
  reading: StartedReading,
  pageLocale: Locale,
  signal: AbortSignal,
  limit = RECOVERY_READ_MS,
): Promise<SavedReading> {
  if (signal.aborted) return UNKNOWN
  const request = new AbortController()
  const cancel = () => request.abort()
  const timer = window.setTimeout(cancel, limit)
  signal.addEventListener('abort', cancel)
  try {
    return await Promise.race([
      read(reading, pageLocale, request.signal),
      new Promise<SavedReading>((resolve) =>
        request.signal.addEventListener('abort', () => resolve(UNKNOWN), { once: true }),
      ),
    ])
  } finally {
    window.clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}

/** 等到有定论；到上限返回最后一次读到的状态，`signal` 取消（离开页面、换了输入）时返回 null */
export async function waitForReading(
  reading: StartedReading,
  pageLocale: Locale,
  signal: AbortSignal,
): Promise<SavedReading | null> {
  let saved = UNKNOWN
  let spent = 0
  // 本段前台时间的起点；在后台时为 null，不计时也不读取
  let since: number | null = document.visibilityState === 'hidden' ? null : Date.now()
  let shown = () => {}
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') {
      if (since !== null) spent += Date.now() - since
      since = null
    } else {
      since ??= Date.now()
      shown()
    }
  }
  const onAbort = () => shown()
  document.addEventListener('visibilitychange', onVisibility)
  signal.addEventListener('abort', onAbort)
  const left = () => RECOVERY_LIMIT_MS - spent - (since === null ? 0 : Date.now() - since)
  try {
    while (!signal.aborted) {
      if (since === null) {
        await new Promise<void>((resolve) => {
          shown = resolve
        })
        continue
      }
      if (left() <= 0) return saved
      saved = await lookupReading(reading, pageLocale, signal, Math.min(RECOVERY_READ_MS, left()))
      if (signal.aborted) break
      if (saved.status !== 'generating' && saved.status !== 'unknown') return saved
      await sleep(Math.min(RECOVERY_POLL_MS, Math.max(0, left())), signal)
    }
    return null
  } finally {
    document.removeEventListener('visibilitychange', onVisibility)
    signal.removeEventListener('abort', onAbort)
  }
}
