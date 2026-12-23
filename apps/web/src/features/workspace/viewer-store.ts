import { useEffect, useState, useSyncExternalStore } from 'react'
import { settleFormMemory } from '../tools/form-memory.ts'
import { getViewerSpaces } from './viewer.functions.ts'

/**
 * 当前访客（是否登录与可进入的空间）的页面级共享状态：页头账户菜单与工具页的档案入口都从这一个 store 读，
 * 共用同一次请求（add-birth-profiles-daily-horoscope design D4「复用页头的 viewer 状态，不另发请求」）。
 * 只在浏览器水合后读取。服务端确认的访客（布局 loader 给的 seed）只用来在 store 为空时初始化它；
 * 任何一次读取成功（含换了账号、已退出）都覆盖 store 并通知所有订阅者；读取失败不写 store、不缓存，允许之后重读。
 */
type ViewerSpace = Awaited<ReturnType<typeof getViewerSpaces>>['spaces'][number]
export type Viewer =
  | {
      readonly signedIn: true
      readonly userId?: string | undefined
      readonly name: string
      readonly spaces: ViewerSpace[]
    }
  | { readonly signedIn: false; readonly name: string; readonly spaces: ViewerSpace[] }

const SIGNED_OUT: Viewer = { signedIn: false, name: '', spaces: [] }
let pending: Promise<Viewer | undefined> | undefined
let current: Viewer | null = null
const listeners = new Set<() => void>()
/** 本页已确认的登录状态（router.tsx 只在已登录时为进应用区的跳转写语言 Cookie） */
export let viewerSignedIn = false

function publish(viewer: Viewer): void {
  current = viewer
  viewerSignedIn = viewer.signedIn
  // 排盘表单记住的资料：访客填的归入刚确认的账号，别的账号填的删掉
  const state = viewerStateOf(viewer)
  if (state.status !== 'unknown') settleFormMemory(state.status === 'guest' ? null : state.userId)
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** 读取当前访客并写入 store；失败时得到 undefined，store 不变。同一页面里共用一次成功的读取 */
export function loadViewer(): Promise<Viewer | undefined> {
  return pending ?? reloadViewer()
}

/** 各次读取按发出先后编号；`published` 是 store 里那份的编号 */
let issued = 0
let published = 0

/**
 * 不用已有或进行中的读取，重新问一次服务端（回到工具页恢复填写内容前核对账号）。期间 store 保持原样；
 * 更早发出、更晚到的答复不覆盖新的，它的调用方得到 store 里较新的那份。
 */
export function reloadViewer(): Promise<Viewer | undefined> {
  const order = ++issued
  const failed = () => {
    if (order === issued) pending = undefined
    return undefined
  }
  pending = getViewerSpaces().then((viewer: Viewer | undefined) => {
    // 服务端函数收到不是框架格式的失败响应（如 500 的 JSON 报错体）时不抛错而是解析成 undefined，
    // 同样按读取失败处理，不能在页面上留下未捕获异常
    if (typeof viewer?.signedIn !== 'boolean') return failed()
    if (order < published) return current ?? undefined
    published = order
    publish(viewer)
    return viewer
  }, failed)
  return pending
}

/** 页面初始身份三态：区分「尚未加载」、「已确认访客」与「已确认登录账号」 */
export type ViewerState =
  | { readonly status: 'unknown' }
  | { readonly status: 'guest' }
  | { readonly status: 'signed_in'; readonly userId: string }

/** 将 Viewer 快照归为三态；旧数据或 seed 缺少 userId 时保持 unknown，不误认成访客 */
export function viewerStateOf(viewer: Viewer | null | undefined): ViewerState {
  if (!viewer) return { status: 'unknown' }
  if (!viewer.signedIn) return { status: 'guest' }
  return viewer.userId ? { status: 'signed_in', userId: viewer.userId } : { status: 'unknown' }
}

/** 重新问服务端：当前登录的是不是这个账号。读取失败、已退出都不是 */
export async function isCurrentAccount(userId: string): Promise<boolean> {
  const state = viewerStateOf(await reloadViewer())
  return state.status === 'signed_in' && state.userId === userId
}

/** 只读返回内存缓存里的访客身份三态，不发网络请求；未读取时为 unknown */
export function peekViewerState(): ViewerState {
  return viewerStateOf(current)
}

/**
 * 锁存页面首次打开时的身份三态：挂载时若 store 已有结果立即锁定，否则等 `loadViewer()` 首次落定后锁定，
 * 之后不再随 store 变更覆盖；读取失败时不误判成访客。供年度页等延迟挂载解锁卡的页面把初始身份传给解锁卡与问 AI。
 */
export function useInitialViewerState(): ViewerState {
  const stored = useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  )
  const [locked, setLocked] = useState<ViewerState>(() => peekViewerState())
  useEffect(() => {
    if (locked.status !== 'unknown') return
    if (stored) {
      const next = viewerStateOf(stored)
      if (next.status !== 'unknown') setLocked(next)
      return
    }
    void loadViewer()
  }, [locked.status, stored])
  return locked
}

/** 被动订阅 store 变化（不主动发起请求），同步锁存首次确认的访客/登录身份 */
export function useLatchedViewerState(initial?: ViewerState): ViewerState {
  const stored = useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  )
  const [locked, setLocked] = useState<ViewerState>(() =>
    initial && initial.status !== 'unknown' ? initial : peekViewerState(),
  )
  useEffect(() => {
    if (locked.status !== 'unknown') return
    if (initial && initial.status !== 'unknown') {
      setLocked(initial)
      return
    }
    const next = viewerStateOf(stored)
    if (next.status !== 'unknown') setLocked(next)
  }, [initial, locked.status, stored])
  return locked
}

/** 测试与登录状态变化后清除缓存 */
export function resetViewer(): void {
  pending = undefined
  current = null
  viewerSignedIn = false
}

/**
 * 水合前与读取中为 null（有 `seed` 时为 seed）。`seed`：页面已从服务端拿到当前访客（应用区布局的 loader）时
 * 先用它渲染，并在 store 为空时写入 store；水合后照常读取一次，结果覆盖 store。
 * store 为空且读取失败时：有 seed 用 seed，没有才按未登录显示。
 */
export function useViewer(seed?: Viewer): Viewer | null {
  // 服务端与水合时取 null，与服务端输出一致；store 只在浏览器里写
  const stored = useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  )
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    if (seed && !current) publish(seed)
    void loadViewer().then((value) => {
      if (active && !value) setFailed(true)
    })
    return () => {
      active = false
    }
  }, [seed])
  return stored ?? seed ?? (failed ? SIGNED_OUT : null)
}
