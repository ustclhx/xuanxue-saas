import { signOutMark } from '../i18n/home-locale.ts'
import type { ShareInput } from './share.ts'

/**
 * 离开结果页去登录 / 付款 / 问 AI 时暂存的填写内容（事项 391）。只放本标签页的 sessionStorage，每次离开一条，
 * 键带随机标识；浏览记录里只有标识，没有姓名、问题与出生资料。读取与核对见 unlock-return.ts。
 */
export type ReturnTarget = 'reading' | 'chat'

export interface UnlockRecord {
  readonly id: string
  readonly target: ReturnTarget
  readonly kind: string
  /** 发起页的路径：只在同一页面恢复 */
  readonly path: string
  /** 登录 / 付款回跳地址里的 `?unlock=` 令牌；没有回跳的离开（直接进入对话）为 null */
  readonly token: string | null
  /** 发起时的账号；未登录为 null */
  readonly userId: string | null
  readonly expiresAt: number
  /** 存下时的退出编号（home-locale.ts）；没有的（旧格式）按初始值 */
  readonly signOutMark?: string
  /** 与 `#r=` 分享片段相同的输入 */
  readonly share: ShareInput
  /** 提交给服务端的原始输入，可含姓名、问题 */
  readonly input: unknown
}

const PREFIX = 'xuanxue.unlock-return.'
const RETURN_TTL_MS = 30 * 60_000

function storage(): Storage | undefined {
  try {
    return window.sessionStorage
  } catch {
    return undefined
  }
}

const keys = (store: Storage) =>
  Array.from({ length: store.length }, (_, index) => store.key(index) ?? '').filter((key) =>
    key.startsWith(PREFIX),
  )

const nullableText = (value: unknown) => value === null || typeof value === 'string'

function isRecord(value: unknown): value is UnlockRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<keyof UnlockRecord, unknown>
  return (
    typeof record.id === 'string' &&
    (record.target === 'reading' || record.target === 'chat') &&
    typeof record.kind === 'string' &&
    typeof record.path === 'string' &&
    nullableText(record.token) &&
    nullableText(record.userId) &&
    typeof record.expiresAt === 'number' &&
    !!record.share &&
    typeof record.share === 'object'
  )
}

/** 未过期、属于当前页面、存下后没有在任何标签页退出过的记录才能用 */
export const recordUsable = (record: UnlockRecord) =>
  record.expiresAt > Date.now() &&
  record.path === window.location.pathname &&
  (record.signOutMark ?? '') === signOutMark()

/** 读一条记录；认不出来的（损坏、缺字段）当场删掉 */
function read(key: string): UnlockRecord | null {
  const store = storage()
  const raw = store?.getItem(key)
  if (!raw) return null
  try {
    const value: unknown = JSON.parse(raw)
    if (isRecord(value) && key === PREFIX + value.id) return value
  } catch {
    // 不是 JSON，按损坏处理
  }
  store?.removeItem(key)
  return null
}

export const recordById = (id: string) => read(PREFIX + id)

function allRecords(): UnlockRecord[] {
  const store = storage()
  return store ? keys(store).flatMap((key) => read(key) ?? []) : []
}

export const recordByToken = (token: string) =>
  allRecords().find((record) => record.token === token) ?? null

export const dropRecord = (id: string) => storage()?.removeItem(PREFIX + id)

/** 存一条记录并清掉过期的；存储不可用时返回 null，回来后不恢复，访客重新填写 */
export function saveRecord(
  record: Omit<UnlockRecord, 'id' | 'path' | 'expiresAt' | 'signOutMark'>,
): string | null {
  for (const other of allRecords()) if (other.expiresAt <= Date.now()) dropRecord(other.id)
  const store = storage()
  const id = crypto.randomUUID()
  try {
    store?.setItem(
      PREFIX + id,
      JSON.stringify({
        ...record,
        id,
        path: window.location.pathname,
        expiresAt: Date.now() + RETURN_TTL_MS,
        signOutMark: signOutMark(),
      } satisfies UnlockRecord),
    )
  } catch {
    return null
  }
  return store ? id : null
}

/** 退出登录：解锁流程存下的内容全部删除 */
export function forgetUnlockRecords() {
  const store = storage()
  if (store) for (const key of keys(store)) store.removeItem(key)
}
