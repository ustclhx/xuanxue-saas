import { useEffect, useState, useSyncExternalStore } from 'react'
import { signOutMark } from '../i18n/home-locale.ts'
import { settleFormMemory } from '../tools/form-memory.ts'
import { getViewerSpaces } from './viewer.functions.ts'

/**
 * 当前访客（是否登录与可进入的空间）的页面级共享状态：页头账户菜单与工具页的档案入口都从这一个 store 读，
 * 共用同一次请求（add-birth-profiles-daily-horoscope design D4「复用页头的 viewer 状态，不另发请求」）。
 * 只在浏览器水合后读取。服务端确认的访客（布局 loader 给的 seed）只用来在 store 为空时初始化它；
 * 任何一次读取成功（含换了账号、已退出）都覆盖 store 并通知所有订阅者；读取失败不写 store、不缓存，允许之后重读。
 * 每份答复只在它发出时的退出编号（home-locale.ts）仍有效时算数：之后在任一标签页退出过，store 里的只供页头显示，
 * 不再当作当前身份交出去。seed 是页面数据，不知道何时查的，同样只供显示。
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
/** `pending` 与 `current` 发出查询时的退出编号；`current` 来自 seed 时为 null */
let pendingMark = ''
let currentMark: string | null = null
const UNKNOWN: ViewerState = { status: 'unknown' }
/** `current` 归成的身份三态；每次写入时算一次，供 useSyncExternalStore 取到同一个对象 */
let currentState: ViewerState = UNKNOWN
const listeners = new Set<() => void>()
/** 本页已确认的登录状态（router.tsx 只在已登录时为进应用区的跳转写语言 Cookie） */
export let viewerSignedIn = false

/** 每次从浏览器缓存回来是新的一轮：之前发出的查询可能问的是离开前的账号，答复作废 */
let round = 0
/** 各次读取按发出先后编号；`published` 是 store 里那份的编号，`confirmed` 是最近一次采用答复的轮次 */
let issued = 0
let published = 0
let confirmed = 0
/** 一次查询发出时的情况 */
interface Read {
  readonly order: number
  readonly round: number
  readonly mark: string
}

/**
 * 写 store 的唯一入口。服务端的答复必须带上它的查询，还算不算数在这里判断，调用处不用自己查：
 * 之后退出过、又从缓存回来过、或已有更新的答复，都不写。`null` 是本页自己定的（seed、按没登录显示）。
 */
function publish(viewer: Viewer, read: Read | null): void {
  if (read) {
    if (read.mark !== signOutMark() || read.round !== round || read.order < published) return
    published = read.order
    confirmed = read.round
  }
  current = viewer
  currentMark = read?.mark ?? null
  currentState = viewerStateOf(viewer)
  viewerSignedIn = viewer.signedIn
  settleFormMemory(peekViewerState())
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** 读取当前访客并写入 store；失败时得到 undefined，store 不变。同一页面里共用一次成功的读取，之后退出过就重读 */
export function loadViewer(): Promise<Viewer | undefined> {
  return pending && pendingMark === signOutMark() ? pending : reloadViewer()
}

/**
 * 不用已有或进行中的读取，重新问一次服务端（回到工具页恢复填写内容前核对账号）。期间 store 保持原样；
 * 更早发出、更晚到的答复不覆盖新的，它的调用方得到 store 里较新的那份；从缓存回来之前发出的，改等这一轮的答复。
 */
export function reloadViewer(): Promise<Viewer | undefined> {
  const read: Read = { order: ++issued, round, mark: signOutMark() }
  pendingMark = read.mark
  const failed = () => {
    if (read.order === issued) pending = undefined
    return undefined
  }
  pending = getViewerSpaces().then((viewer: Viewer | undefined) => {
    // 服务端函数收到不是框架格式的失败响应（如 500 的 JSON 报错体）时不抛错而是解析成 undefined，
    // 同样按读取失败处理，不能在页面上留下未捕获异常
    if (typeof viewer?.signedIn !== 'boolean') return failed()
    // 等答复期间在任一标签页退出过：答复说的是退出前，不算数
    if (read.mark !== signOutMark()) return failed()
    if (read.round !== round) return read.order === issued ? reloadViewer() : pending
    publish(viewer, read)
    return current ?? undefined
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

/** 重新问服务端：当前登录的是不是这个账号。读取失败、已退出、等答复期间在任一标签页退出过，都不是 */
export async function isCurrentAccount(userId: string): Promise<boolean> {
  const state = viewerStateOf(await reloadViewer())
  return state.status === 'signed_in' && state.userId === userId
}

/** 从浏览器缓存回来时核对账号的最长等待 */
export const RECHECK_LIMIT_MS = 3_000
/** 已离开、还没回来：这期间核对有了结果也不解除遮挡 */
let away = false

/** 登录着的离开时收起页头菜单、遮住账号入口（site/account-menu.tsx），原样回来时不露出旧名字 */
function hideOnLeave(): void {
  away = true
  if (!viewerSignedIn) return
  document.documentElement.dataset.checkingAccount = ''
  for (const menu of document.querySelectorAll('details[data-dismiss][open]'))
    menu.removeAttribute('open')
}

/** 页面从浏览器缓存原样回来：重新问一次，这一轮确认了才显示；问不到按没登录显示。没登录的不问 */
async function recheckOnReturn(event: PageTransitionEvent): Promise<void> {
  if (!event.persisted) return
  away = false
  const run = ++round
  const show = () => delete document.documentElement.dataset.checkingAccount
  const forget = () => publish(SIGNED_OUT, null)
  if (!viewerSignedIn) return void show()
  // 离开后、页面停住前才确认登录的，离开时没有遮
  document.documentElement.dataset.checkingAccount = ''
  if (currentMark !== signOutMark()) {
    forget()
    show()
  }
  const asked = issued
  const over = () => away || run !== round
  // 填写内容的核对（tools/return-check.ts）也会问；它没问才由这里问，不重复请求
  await new Promise((resolve) => setTimeout(resolve))
  if (over()) return
  await Promise.race([
    asked === issued ? reloadViewer() : pending,
    new Promise<undefined>((resolve) => setTimeout(resolve, RECHECK_LIMIT_MS)),
  ])
  if (over()) return
  if (confirmed !== run) forget()
  show()
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', hideOnLeave)
  window.addEventListener('pageshow', (event) => void recheckOnReturn(event))
}

/** 只读返回内存缓存里的访客身份三态，不发网络请求；未读取、只有 seed、读取后退出过时为 unknown */
export function peekViewerState(): ViewerState {
  return currentMark === signOutMark() ? currentState : UNKNOWN
}

/**
 * 锁存页面首次打开时的身份三态：挂载时若 store 已有结果立即锁定，否则等 `loadViewer()` 首次落定后锁定，
 * 之后不再随 store 变更覆盖；读取失败时不误判成访客。供年度页等延迟挂载解锁卡的页面把初始身份传给解锁卡与问 AI。
 */
export function useInitialViewerState(): ViewerState {
  const known = useSyncExternalStore(subscribe, peekViewerState, () => UNKNOWN)
  const [locked, setLocked] = useState<ViewerState>(() => peekViewerState())
  useEffect(() => {
    if (locked.status !== 'unknown') return
    if (known.status !== 'unknown') setLocked(known)
    else void loadViewer()
  }, [locked.status, known])
  return locked
}

/** 被动订阅 store 变化（不主动发起请求），同步锁存首次确认的访客/登录身份 */
export function useLatchedViewerState(initial?: ViewerState): ViewerState {
  const known = useSyncExternalStore(subscribe, peekViewerState, () => UNKNOWN)
  const [locked, setLocked] = useState<ViewerState>(() =>
    initial && initial.status !== 'unknown' ? initial : peekViewerState(),
  )
  useEffect(() => {
    if (locked.status !== 'unknown') return
    if (initial && initial.status !== 'unknown') {
      setLocked(initial)
      return
    }
    if (known.status !== 'unknown') setLocked(known)
  }, [initial, locked.status, known])
  return locked
}

/** 测试与登录状态变化后清除缓存 */
export function resetViewer(): void {
  pending = undefined
  current = null
  currentMark = null
  currentState = UNKNOWN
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
    if (seed && !current) publish(seed, null)
    void loadViewer().then((value) => {
      if (active && !value) setFailed(true)
    })
    return () => {
      active = false
    }
  }, [seed])
  return stored ?? seed ?? (failed ? SIGNED_OUT : null)
}
