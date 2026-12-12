import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { getViewerSpaces } from './viewer.functions.ts'

/**
 * 当前访客（是否登录与可进入的空间）的页面级共享状态：页头账户菜单与工具页的档案入口都从这一个 store 读，
 * 共用同一次请求（add-birth-profiles-daily-horoscope design D4「复用页头的 viewer 状态，不另发请求」）。
 * 只在浏览器水合后读取。服务端确认的访客（布局 loader 给的 seed）在 store 为空或与已缓存状态不一致时写入 store；
 * 任何一次读取成功（含换了账号、已退出）都覆盖 store 并通知所有订阅者；读取失败不写 store、不缓存，允许之后重读。
 * 客户端切换路由或从往返缓存恢复时经 invalidateViewer 允许重新核对，不再把登录前的未登录结果永久留在内存里。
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
let inFlight: Promise<Viewer | undefined> | undefined
let settled = false
let generation = 0
let current: Viewer | null = null
const listeners = new Set<() => void>()
let pageshowBound = false
/** 本页已确认的登录状态（router.tsx 只在已登录时为进应用区的跳转写语言 Cookie） */
export let viewerSignedIn = false

function publish(viewer: Viewer): void {
  current = viewer
  viewerSignedIn = viewer.signedIn
  for (const listener of listeners) listener()
}

function bindPageshow(): void {
  if (pageshowBound || typeof window === 'undefined') return
  pageshowBound = true
  // 浏览器往返缓存（bfcache）恢复页面时组件不重新挂载，若登录前缓存了未登录状态需重新核对一次
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return
    invalidateViewer()
    refreshViewerIfObserved()
  })
}

function subscribe(listener: () => void): () => void {
  bindPageshow()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * 读取当前访客并写入 store；失败时得到 undefined，store 不变。
 * 同页并发调用共用同一次在途请求；已落定后直接返回当前快照，除非传入 `force: true` 或先经 `invalidateViewer()`。
 */
export function loadViewer(options?: { readonly force?: boolean }): Promise<Viewer | undefined> {
  if (!options?.force) {
    if (settled && current) return Promise.resolve(current)
    if (inFlight) return inFlight
  }
  const gen = ++generation
  const request = getViewerSpaces().then(
    (viewer: Viewer | undefined) => {
      if (inFlight === request) inFlight = undefined
      // 过期响应（期间已重置、跳转或发起更新请求）丢弃，避免把新登录态覆盖回旧的未登录态
      if (gen !== generation) return current ?? undefined
      // 服务端函数收到不是框架格式的失败响应（如 500 的 JSON 报错体）时不抛错而是解析成 undefined，
      // 同样按读取失败处理，不能在页面上留下未捕获异常
      if (typeof viewer?.signedIn !== 'boolean') return undefined
      settled = true
      publish(viewer)
      return viewer
    },
    () => {
      if (inFlight === request) inFlight = undefined
      return undefined
    },
  )
  inFlight = request
  return request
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

/**
 * 客户端切换路由或从浏览器往返缓存恢复时调用：使上次读取失效，允许下一页重新核对登录状态。
 * 已登录时保留当前快照避免导航期间闪现登录入口；未登录时清掉快照，免得新页面锁存过期的访客态或盖过服务端 seed。
 */
export function invalidateViewer(): void {
  generation += 1
  inFlight = undefined
  settled = false
  if (!current?.signedIn) {
    current = null
    viewerSignedIn = false
  }
}

/** 仍有订阅者挂载在页面上（如复用同一布局的客户端跳转或 bfcache 恢复）且尚未重新读取时发起一次核对 */
export function refreshViewerIfObserved(): void {
  if (listeners.size > 0 && !settled && !inFlight) void loadViewer()
}

/** 测试与登录状态变化后清除缓存 */
export function resetViewer(): void {
  generation += 1
  inFlight = undefined
  settled = false
  current = null
  viewerSignedIn = false
}

function seedKey(seed: Viewer | undefined): string {
  if (!seed) return ''
  if (!seed.signedIn) return 'out'
  return `in:${seed.userId ?? ''}:${seed.name}:${seed.spaces
    .map((space) => `${space.id}:${space.slug}:${space.name}:${space.isPersonal}`)
    .join(',')}`
}

/**
 * 水合前与读取中为 null（有 `seed` 时为 seed）。`seed`：页面已从服务端拿到当前访客（应用区布局、
 * 空间 404 或帐户页的 loader）时先用它渲染，并在 store 为空或与旧登录态不一致时写入 store；
 * 水合后照常读取一次，结果覆盖 store。store 为空且读取失败时：有 seed 用 seed，没有才按未登录显示。
 */
export function useViewer(seed?: Viewer): Viewer | null {
  // 服务端与水合时取 null，与服务端输出一致；store 只在浏览器里写
  const stored = useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  )
  const [failed, setFailed] = useState(false)
  const key = seedKey(seed)
  const seedRef = useRef(seed)
  seedRef.current = seed
  useEffect(() => {
    let active = true
    const nextSeed = key ? seedRef.current : undefined
    const seedDiffers =
      nextSeed !== undefined &&
      (!current ||
        current.signedIn !== nextSeed.signedIn ||
        (nextSeed.signedIn &&
          current.signedIn &&
          nextSeed.userId !== undefined &&
          current.userId !== nextSeed.userId))
    if (nextSeed && seedDiffers) publish(nextSeed)
    void loadViewer({ force: seedDiffers && settled }).then((value) => {
      if (active && !value) setFailed(true)
    })
    return () => {
      active = false
    }
  }, [key])
  return stored ?? seed ?? (failed ? SIGNED_OUT : null)
}
