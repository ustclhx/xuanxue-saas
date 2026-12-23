import { signOutMark } from '../i18n/home-locale.ts'
import type { ViewerState } from '../workspace/viewer-store.ts'
import { forgetUnlockRecords } from './unlock-records.ts'

/**
 * 排盘表单在本标签页记住的出生资料（sessionStorage）与它属于哪个账号。切换页面、换语言、刷新时带入；
 * 退出、会话过期、换了账号后不再带出（openspec eastern-tool-pages「同组件多入口」）：
 * - 每份记下是谁填的：某账号、已确认的访客、还没确认。没确认的由同一次页面加载里第一个成功的身份答复决定，
 *   等不到就不带进下一个页面，宁可重填也不给错人；已确认的访客填的归入之后登录的账号；
 * - 有账号的读取前重新问服务端当前是谁（use-birth-tool.ts）；任何一次确认的结果对不上就删（settleFormMemory）；
 * - 退出时删掉本标签页的，并换一个退出编号（home-locale.ts）：其他已打开的标签页里，编号不同的一律作废。
 */

/** 八字、紫微、命盘查询、年度与韩语만세력 / 궁합（本人）共用一份输入，切页时带入 */
export const BIRTH_STORAGE_KEY = 'xuanxue.bazi.birth'

/** 表单里的内容是谁填的，以及开始填时的退出编号 */
export interface FormOwner {
  owner: ViewerState
  readonly mark: string
}
export interface FormMemory extends FormOwner {
  /** 存下它的那次页面加载 */
  readonly page: number
  readonly values: unknown
}

/** 只用来认出是不是同一次页面加载：站内跳转不变，刷新或另开页面就不同 */
const pageLoad = () => performance.timeOrigin

/** 浏览器的 sessionStorage；访问本身也可能抛错（禁用站点数据时） */
export function sessionStore(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage
  } catch {
    return undefined
  }
}

/** 读出还有效的一份；认不出来的（含旧格式）、之后退出过的、别的页面没等到确认的，当场删掉 */
export function readFormMemory(
  storage: Partial<Storage> | undefined = sessionStore(),
): FormMemory | null {
  try {
    const text = storage?.getItem?.(BIRTH_STORAGE_KEY)
    if (!text) return null
    const value = parse(text)
    if (
      value?.mark === signOutMark() &&
      (value.owner.status !== 'unknown' || value.page === pageLoad())
    )
      return value
    storage?.removeItem?.(BIRTH_STORAGE_KEY)
  } catch {
    // 存储不可用：没有可带入的内容
  }
  return null
}

function parse(text: string): FormMemory | null {
  try {
    const value = JSON.parse(text) as Partial<FormMemory> | null
    return typeof value?.owner?.status === 'string' ? (value as FormMemory) : null
  } catch {
    return null
  }
}

export function writeFormMemory(
  values: unknown,
  { owner, mark }: FormOwner,
  storage: Pick<Storage, 'setItem'> | undefined = sessionStore(),
): void {
  try {
    storage?.setItem(
      BIRTH_STORAGE_KEY,
      JSON.stringify({ owner, mark, page: pageLoad(), values } satisfies FormMemory),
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

/** 页面上正打开的排盘表单；内容为空的是 null */
const openForms = new Set<{ readonly current: FormOwner | null }>()
export function trackForm(form: { readonly current: FormOwner | null }): () => void {
  openForms.add(form)
  return () => openForms.delete(form)
}

/** 确认了当前是谁：没确认的、访客填的归他；别的账号填的，从存储里删掉 */
export function settleFormMemory(viewer: ViewerState): void {
  if (viewer.status === 'unknown') return
  for (const { current } of openForms)
    if (current && current.owner.status !== 'signed_in') current.owner = viewer
  const memory = readFormMemory()
  if (!memory) return
  if (memory.owner.status !== 'signed_in')
    writeFormMemory(memory.values, { ...memory, owner: viewer })
  else if (viewer.status !== 'signed_in' || viewer.userId !== memory.owner.userId) clearFormMemory()
}

/** 退出登录或注销账号：本标签页存的填写内容全部删除；其他标签页的由退出编号作废 */
export function forgetFilledContent(): void {
  forgetUnlockRecords()
  clearFormMemory()
}
