import { signedOutSince } from '../i18n/home-locale.ts'
import { forgetUnlockRecords } from './unlock-records.ts'

/**
 * 排盘表单在本标签页记住的出生资料（sessionStorage）与它属于哪个账号。切换页面、换语言、刷新时带入；
 * 退出、会话过期、换了账号后不再带出（openspec eastern-tool-pages「同组件多入口」）：
 * - 每份记下填写时的账号；访客填的为 null，之后本标签页确认登录了谁就归入谁；
 * - 有账号的读取前重新问服务端当前是谁（use-birth-tool.ts）；任何一次确认的结果对不上就删（settleFormMemory）；
 * - 退出时删掉本标签页的，并在 localStorage 记下时间（home-locale.ts）：其他已打开的标签页里，早于它的一律作废。
 */

/** 八字、紫微、命盘查询、年度与韩语만세력 / 궁합（本人）共用一份输入，切页时带入 */
export const BIRTH_STORAGE_KEY = 'xuanxue.bazi.birth'

export interface FormMemory {
  /** 填写时的账号；访客为 null */
  readonly userId: string | null
  readonly savedAt: number
  readonly values: unknown
}

/** 浏览器的 sessionStorage；访问本身也可能抛错（禁用站点数据时） */
export function sessionStore(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage
  } catch {
    return undefined
  }
}

/** 读出还有效的一份；认不出来的（含不带账号的旧格式）与退出前存的当场删掉 */
export function readFormMemory(
  storage: Partial<Storage> | undefined = sessionStore(),
): FormMemory | null {
  try {
    const text = storage?.getItem?.(BIRTH_STORAGE_KEY)
    if (!text) return null
    const value = parse(text)
    if (value && !signedOutSince(value.savedAt)) return value
    storage?.removeItem?.(BIRTH_STORAGE_KEY)
  } catch {
    // 存储不可用：没有可带入的内容
  }
  return null
}

function parse(text: string): FormMemory | null {
  try {
    const value = JSON.parse(text) as Partial<FormMemory> | null
    const known =
      (value?.userId === null || typeof value?.userId === 'string') &&
      typeof value.savedAt === 'number'
    return known ? (value as FormMemory) : null
  } catch {
    return null
  }
}

export function writeFormMemory(
  values: unknown,
  userId: string | null,
  storage: Pick<Storage, 'setItem'> | undefined = sessionStore(),
  savedAt = Date.now(),
): void {
  try {
    storage?.setItem(
      BIRTH_STORAGE_KEY,
      JSON.stringify({ userId, savedAt, values } satisfies FormMemory),
    )
  } catch {
    // 配额已满或被禁用：跨页保留失效，排盘照常
  }
}

export function clearFormMemory(): void {
  try {
    sessionStore()?.removeItem(BIRTH_STORAGE_KEY)
  } catch {
    // 存储不可用，也就没有残留
  }
}

/** 服务端确认了当前是谁（未登录为 null）：访客填的归入该账号，别的账号填的删掉 */
export function settleFormMemory(userId: string | null): void {
  const memory = readFormMemory()
  if (!memory || memory.userId === userId) return
  if (memory.userId === null) writeFormMemory(memory.values, userId, undefined, memory.savedAt)
  else clearFormMemory()
}

/** 退出登录或注销账号：本标签页存的填写内容全部删除；其他标签页的由退出时间作废 */
export function forgetFilledContent(): void {
  forgetUnlockRecords()
  clearFormMemory()
}
