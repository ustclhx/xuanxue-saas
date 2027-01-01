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
 * 断开后最多等多久。生产近 60 天一份报告最长约 57 秒写完（事项 504，2027-01-01 查），取约两倍，
 * 断在刚开始生成时也等得到；再久多半是服务端出了问题，改为给出「打开报告」。页面在后台的时间不计入。
 */
export const RECOVERY_LIMIT_MS = 120_000
export const RECOVERY_POLL_MS = 2_000
/** 单次读取的上限：刚回到前台时请求可能一直没有答复，不设上限会让上面的总时长失效 */
export const RECOVERY_READ_MS = 10_000

const UNKNOWN: SavedReading = { status: 'unknown' }
const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))

async function read(reading: StartedReading, pageLocale: Locale): Promise<SavedReading> {
  const { slug, id, kind, locale, userId } = reading
  try {
    const { status, content } = await getReading({ data: { slug, id } })
    return { status, content: content ?? '' }
  } catch (error) {
    const missing = isNotFound(error)
    if (!missing && !isLoginRedirect(error)) return UNKNOWN
    // 换了账号时原账号的空间同样是 404，封禁在读取时也只表现为转登录页：用带账号的核对区分原因
    try {
      await checkReadingOffer({ data: { kind, locale, accountUserId: userId } })
      return missing ? { status: 'missing' } : UNKNOWN
    } catch (reason) {
      const message = sessionEndMessage(reason, pageLocale)
      return message ? { status: 'ended', message } : UNKNOWN
    }
  }
}

/** 读一次保存的状态 */
export const lookupReading = (reading: StartedReading, pageLocale: Locale) =>
  Promise.race([read(reading, pageLocale), wait(RECOVERY_READ_MS).then(() => UNKNOWN)])

const pageVisible = () =>
  new Promise<void>((resolve) => {
    if (document.visibilityState !== 'hidden') return resolve()
    document.addEventListener('visibilitychange', () => resolve(), { once: true })
  })

/** 等到有定论；到上限返回最后一次读到的状态，`current` 变为 false（离开页面、换了输入）时返回 null */
export async function waitForReading(
  reading: StartedReading,
  pageLocale: Locale,
  current: () => boolean,
): Promise<SavedReading | null> {
  let left = RECOVERY_LIMIT_MS
  for (;;) {
    await pageVisible()
    if (!current()) return null
    const started = Date.now()
    const saved = await lookupReading(reading, pageLocale)
    if (!current()) return null
    if ((saved.status !== 'generating' && saved.status !== 'unknown') || left <= 0) return saved
    await wait(RECOVERY_POLL_MS)
    // 手机切后台会冻结计时器，醒来时钟跳过一大段：一轮最多按读取上限加间隔计，冻结的时间不耗掉等待
    left -= Math.min(Date.now() - started, RECOVERY_READ_MS + RECOVERY_POLL_MS)
  }
}
