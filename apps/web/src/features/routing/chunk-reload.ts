// 路由分块、启动分块取不到时（发布后短时间内新旧版本混用，或旧标签页要的分块已不在新版里）的处理：
// 交给 <head> 内联的 asset-recovery.ts，先绕过缓存重取，再刷新一次。额度、离线、填过表单等条件都在那里判断，
// 这里只负责认出这类错误、登记进行中的写请求。服务端函数的 POST（start.ts）与认证接口（auth-client.ts）统一登记；
// 自己写 fetch 的写请求、连续几步的付款流程用 holdReloadDuring 包住，写完整页跳转用 leaveTo（write-requests-hold.test.ts 检查）。
// 不刷新时把原错误交回页面原有的处理（路由错误页等），保留当前页面。
//
// TanStack Router 的懒加载组件遇到同类错误会按 `tanstack_router_reload:<错误消息>` 自己再刷一次。
// 这里每次处理都先写下它的记录，让刷新只由这里决定；会话存储写不进去时改掉错误消息开头，
// 让路由不再识别成缺块（错误对象不变，交回原有处理）。
import type { AssetRecovery } from './asset-recovery.ts'

const ROUTER_RELOAD_PREFIX = 'tanstack_router_reload:'

type ReloadTarget = Pick<Window, 'addEventListener' | 'sessionStorage'> & {
  __assetRecovery?: AssetRecovery
}

/**
 * 浏览器「取不到动态导入的脚本」的错误（前三条与 @tanstack/router-core 的 isModuleNotFoundError 相同），
 * 以及 Vite 取不到分块样式表的错误
 */
export function isChunkLoadError(error: unknown): error is Error {
  const message = (error as { message?: unknown } | null)?.message
  return (
    typeof message === 'string' &&
    (message.startsWith('Failed to fetch dynamically imported module') ||
      message.startsWith('error loading dynamically imported module') ||
      message.startsWith('Importing a module script failed') ||
      message.startsWith('Unable to preload CSS for '))
  )
}

// ── 不能刷新的页面状态 ──────────────────────────────────────────

let holds = 0

/** 登记一段不能被自动刷新打断的写操作；返回解除函数。业务代码用 holdReloadDuring 包住写请求 */
export function holdReload(): () => void {
  holds++
  let released = false
  return () => {
    if (released) return
    released = true
    holds--
  }
}

/**
 * 写请求（结账、退款申请、后台退款审核、付款回跳确认等）发出时登记、请求结束才解除，
 * 与组件挂载卸载无关：请求还挂着时离开页面，脚本分块失效也不会自动刷新打断它。
 */
export async function holdReloadDuring<T>(request: () => Promise<T>): Promise<T> {
  const release = holdReload()
  try {
    return await request()
  } finally {
    release()
  }
}

/**
 * 写请求成功后整页跳转（去支付、登录成功、退出等）：浏览器离开前还要等新页面响应，这段时间也不自动刷新。
 * 不提前解除；从浏览器的后退缓存原样回来时才解除。
 */
export function leaveTo(url: string, how: 'assign' | 'replace' = 'assign') {
  const release = holdReload()
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) release()
  })
  window.location[how](url)
}

/** 有登记的写操作时不自动刷新 */
export const reloadHeld = () => holds > 0

// ── 决定与执行 ──────────────────────────────────────────────────

/** 让路由库不再为这条错误自行刷新；会话存储不可用时改掉消息开头，路由就不会识别成缺块 */
function disarmRouterReload(target: ReloadTarget, error: Error) {
  const key = `${ROUTER_RELOAD_PREFIX}${error.message}`
  try {
    target.sessionStorage.setItem(key, '1')
    // 读不回来（读取被禁用）时路由读存储会另抛异常，同样改掉消息
    if (target.sessionStorage.getItem(key) !== '1') throw new Error('unreadable')
  } catch {
    try {
      Object.defineProperty(error, 'message', { value: `[reload skipped] ${error.message}` })
    } catch {}
  }
}

/**
 * Vite 在动态分块（含其预加载依赖、启动分块）加载失败时派发 vite:preloadError，原错误在 event.payload。
 * 决定刷新时阻止报错继续抛出：此时那次导入以 undefined 完成，调用方需要容忍（见 client.tsx）。
 */
export function installChunkReload(target: ReloadTarget = window) {
  const recover = target.__assetRecovery
  if (recover) recover.held = reloadHeld
  target.addEventListener('vite:preloadError', (event) => {
    const error = (event as Event & { payload?: unknown }).payload
    if (!isChunkLoadError(error)) return
    // Safari 的消息不带地址，由恢复脚本从本页请求过的文件里找
    const urls = error.message.match(/(?:https?:\/)?\/\S+/g) ?? []
    disarmRouterReload(target, error)
    if (recover?.(urls)) event.preventDefault()
  })
}
