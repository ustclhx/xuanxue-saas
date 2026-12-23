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
  /** 与 `#r=` 分享片段相同的输入 */
  readonly share: ShareInput
  /** 提交给服务端的原始输入，可含姓名、问题 */
  readonly input: unknown
}

/** 解锁流程在 sessionStorage 里的键都以此开头，退出登录时一并删除 */
const PREFIX = 'xuanxue.unlock-'
const RECORD_PREFIX = `${PREFIX}return.`
/** 续用结账标识（readings/checkout-intent.ts） */
export const CHECKOUT_KEY = `${PREFIX}checkout`
export const RETURN_TTL_MS = 30 * 60_000

function storage(): Storage | undefined {
  try {
    return window.sessionStorage
  } catch {
    return undefined
  }
}

function keys(prefix: string): string[] {
  const store = storage()
  if (!store) return []
  return Array.from({ length: store.length }, (_, index) => store.key(index) ?? '').filter((key) =>
    key.startsWith(prefix),
  )
}

export function readStored(key: string): unknown {
  try {
    return JSON.parse(storage()?.getItem(key) ?? 'null')
  } catch {
    return null
  }
}

/** 存储不可用时返回 false：回来后不恢复，访客重新填写 */
export function writeStored(key: string, value: unknown): boolean {
  try {
    const store = storage()
    store?.setItem(key, JSON.stringify(value))
    return store !== undefined
  } catch {
    return false
  }
}

export const removeStored = (key: string) => storage()?.removeItem(key)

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

/** 未过期、属于当前页面的记录才能用 */
export const recordUsable = (record: UnlockRecord) =>
  record.expiresAt > Date.now() && record.path === window.location.pathname

export function recordById(id: string): UnlockRecord | null {
  const value = readStored(RECORD_PREFIX + id)
  return isRecord(value) && value.id === id ? value : null
}

function allRecords(): UnlockRecord[] {
  return keys(RECORD_PREFIX)
    .map((key) => readStored(key))
    .filter(isRecord)
}

export const recordByToken = (token: string) =>
  allRecords().find((record) => record.token === token) ?? null

export const dropRecord = (id: string) => removeStored(RECORD_PREFIX + id)

/** 存一条记录并清掉过期的；同一个令牌只指向最后一次离开（续用结账时令牌不变，填写内容可能已改） */
export function saveRecord(record: Omit<UnlockRecord, 'id' | 'path' | 'expiresAt'>): string | null {
  for (const other of allRecords()) {
    if (other.expiresAt <= Date.now()) dropRecord(other.id)
    else if (record.token !== null && other.token === record.token)
      writeStored(RECORD_PREFIX + other.id, { ...other, token: null })
  }
  const id = crypto.randomUUID()
  const saved = writeStored(RECORD_PREFIX + id, {
    ...record,
    id,
    path: window.location.pathname,
    expiresAt: Date.now() + RETURN_TTL_MS,
  } satisfies UnlockRecord)
  return saved ? id : null
}

/** 退出登录：解锁流程存下的内容全部删除 */
export function forgetUnlockRecords() {
  for (const key of keys(PREFIX)) removeStored(key)
}
