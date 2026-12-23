import { UNLOCK_PARAM } from '../readings/unlock-param.ts'
import { loadViewer, reloadViewer } from '../workspace/viewer-store.ts'
import { SHARE_PARAM } from './share.ts'
import {
  dropRecord,
  type ReturnTarget,
  recordById,
  recordByToken,
  recordUsable,
  saveRecord,
  type UnlockRecord,
} from './unlock-records.ts'

/**
 * 从结果页去登录 / 付款 / 问 AI 再回来（事项 391）：恢复填写内容，期间显示「正在恢复」，恢复后把解锁区带进视口。
 *
 * 离开前 leaveForUnlock 把填写内容存进本标签页（unlock-records.ts），浏览记录的 history.state 只记标识与目标。
 * 三种回来的方式都经 openUnlockReturn 核对标识、有效期与账号，对不上就删掉记录、显示正常表单：
 * - 登录 / 付款完成：地址带 `?unlock=`，按令牌找记录；没有记录的令牌（别处打开的链接）沿用令牌里的分享输入；
 * - 按返回键、页面重新加载：按 history.state 的标识找记录；
 * - 按返回键、命中浏览器缓存：页面原样回来，由 watchCachedReturn 核对，对不上就重新加载。
 */
const STATE_KEY = 'xuanxueUnlockReturn'
/** 核对账号的最长等待；与下面脚本里「正在恢复」的上限相同 */
const RESTORE_LIMIT_MS = 15_000

/**
 * 表单里的内联脚本（form.tsx 的 ToolForm，只在服务端输出）：页面脚本下载完之前就生效。
 * 有内容要恢复时给 <html> 加 `data-restoring`，表单显示「正在恢复」而不是空白默认值（app.css），
 * 稍后把同一句话写进表单里的状态区让读屏软件念出（先有区域、后有文字才会念）；
 * 恢复完成或失败由 finishRestoring 去掉，页面脚本没能运行时 15 秒后自行退回正常表单。
 * 同时记下访客是否已自己操作。按返回键回来时丢掉这条历史记录的旧滚动位置：结果还没出来、页面很短，照旧滚动会落到页脚。
 */
export const RESTORING_SCRIPT = `(function(w,d,s,k){var h=d.documentElement.dataset,b=s&&s.${STATE_KEY};if(!b&&!/[?&]${UNLOCK_PARAM}=|[#&]${SHARE_PARAM}=/.test(location.search+location.hash)||'restoring'in h)return;h.restoring='';setTimeout(function(){var n=d.querySelector('[data-restoring-note]');if(n&&'restoring'in h)n.textContent=n.dataset.restoringNote},200);setTimeout(function(){delete h.restoring},${RESTORE_LIMIT_MS});['wheel','touchmove','keydown','pointerdown','mousedown'].forEach(function(t){w.addEventListener(t,function(){h.visitorMoved=''},{once:true,passive:true,capture:true})});if(b)try{var c=JSON.parse(sessionStorage.getItem(k)||'{}');if(c[s.__TSR_key]){delete c[s.__TSR_key].window;sessionStorage.setItem(k,JSON.stringify(c))}}catch(e){}})(window,document,history.state,'tsr-scroll-restoration-v1_3')`

type Marker = { readonly id: string; readonly target: ReturnTarget }

function marker(): Marker | null {
  const value: unknown = window.history.state?.[STATE_KEY]
  return value && typeof value === 'object' && typeof (value as Marker).id === 'string'
    ? (value as Marker)
    : null
}

function setMarker(value: Marker | null) {
  const { [STATE_KEY]: _, ...state } = window.history.state ?? {}
  window.history.replaceState(
    value ? { ...state, [STATE_KEY]: value } : state,
    '',
    window.location.href,
  )
}

export type UnlockReturn =
  /** 不是回来的访问，或令牌不是本标签页发起的 */
  | { readonly status: 'none' }
  /** 对不上、过期、损坏或换了账号：显示正常表单，不带出任何填过的内容 */
  | { readonly status: 'refused' }
  | { readonly status: 'ok'; readonly record: UnlockRecord }

interface Opened {
  readonly key: string
  readonly result: UnlockReturn | Promise<UnlockReturn>
  /** 等解锁卡或问 AI 取走后自动继续；取走后为 null */
  record: UnlockRecord | null
}
let opened: Opened | null = null
let returning: ReturnTarget | null = null
/** 正在恢复的记录：恢复结束时从本标签页删掉（内存里的留给解锁卡自动继续） */
let restoringId: string | null = null

/**
 * 判断本次打开是不是「离开后回来」并取回填写内容。同一次打开里各处调用得到同一个结果。
 * 发起时已登录的要等服务端确认当前账号，这时返回 Promise。
 */
export function openUnlockReturn(): UnlockReturn | Promise<UnlockReturn> {
  const token = new URLSearchParams(window.location.search).get(UNLOCK_PARAM)
  const mark = marker()
  if (!token && !mark) return { status: 'none' }
  const key = `${window.location.pathname} ${token ?? ''} ${token ? '' : mark?.id}`
  if (opened?.key === key) return opened.result
  const record = token ? recordByToken(token) : recordById(mark?.id ?? '')
  if (token && !record) {
    beginReturn('reading')
    opened = { key, record: null, result: { status: 'none' } }
    return opened.result
  }
  restoringId = record?.id ?? null
  const refuse = (): UnlockReturn => {
    if (record) dropRecord(record.id)
    if (opened) opened.record = null
    // 同一轮里其他调用方仍要读到同一个标识，读完再去掉；令牌也去掉，刷新后不会改用其中的分享输入
    queueMicrotask(forgetReturnAddress)
    return { status: 'refused' }
  }
  const accept = (valid: UnlockRecord): UnlockReturn => {
    beginReturn(valid.target)
    return { status: 'ok', record: valid }
  }
  if (!record || !recordUsable(record)) opened = { key, record: null, result: refuse() }
  else if (record.userId === null) opened = { key, record, result: accept(record) }
  else
    opened = {
      key,
      record,
      result: isAccount(record.userId, loadViewer()).then((same) =>
        same ? accept(record) : refuse(),
      ),
    }
  return opened.result
}

function forgetReturnAddress() {
  const url = new URL(window.location.href)
  url.searchParams.delete(UNLOCK_PARAM)
  url.searchParams.delete('checkout')
  const { [STATE_KEY]: _, ...state } = window.history.state ?? {}
  window.history.replaceState(state, '', url)
}

/** 当前登录的是不是发起时的账号；读取失败或太久没有答复按「不是」处理 */
async function isAccount(userId: string, viewer: ReturnType<typeof loadViewer>) {
  const timeout = new Promise<undefined>((resolve) => setTimeout(resolve, RESTORE_LIMIT_MS))
  const current = await Promise.race([viewer, timeout])
  return current?.signedIn === true && current.userId === userId
}

/**
 * 解锁卡 / 问 AI 自动继续要用的记录，只看不取。不等账号核对：内容不显示在页面上，
 * 提交时服务端按 `userId` 核对，换了账号由那里拒绝并提示。
 */
export function peekUnlockRecord(token: string, target: ReturnTarget, kind: string) {
  void openUnlockReturn()
  const record = opened?.record
  return record?.token === token && record.target === target && record.kind === kind ? record : null
}

/** 取走上面的记录：每次回来只自动继续一次 */
export function takeUnlockRecord(token: string, target: ReturnTarget, kind: string) {
  const record = peekUnlockRecord(token, target, kind)
  if (record && opened) {
    opened.record = null
    dropRecord(record.id)
  }
  return record
}

/** 恢复结束（完成、放弃或本来就没有）：显示表单，删掉记录 */
export function finishRestoring() {
  delete document.documentElement.dataset.restoring
  const note = document.querySelector('[data-restoring-note]')
  if (note) note.textContent = ''
  if (restoringId) dropRecord(restoringId)
  restoringId = null
  forgetMarker()
}

function forgetMarker() {
  const mark = marker()
  if (!mark) return
  dropRecord(mark.id)
  setMarker(null)
}

/** 离开结果页之前调用（请求都已成功、马上跳转）：按返回键或登录 / 付款后回来时能恢复输入、结果和位置 */
export function leaveForUnlock(record: Omit<UnlockRecord, 'id' | 'path' | 'expiresAt'>) {
  returning = null
  const previous = marker()
  if (previous) dropRecord(previous.id)
  const id = saveRecord(record)
  if (!id) return setMarker(null)
  setMarker({ id, target: record.target })
  const restoreControls = keepControlsOutOfHistory()
  // 路由在 pagehide 里把滚动交还给浏览器，返回时浏览器会先跳到旧位置（此时没有结果，那里是页脚）。
  // 这里登记得更晚、随后执行，让这条历史记录回来时停在顶部的「正在恢复」，恢复后再带到解锁区
  window.addEventListener('pagehide', holdScroll, { once: true })
  watchCachedReturn(id, restoreControls)
}

function holdScroll() {
  window.history.scrollRestoration = 'manual'
}

/**
 * 浏览器会把输入框里的字随浏览记录存下来，按返回键时自己填回去，绕过上面的核对。
 * 离开前关掉（autocomplete=off 的控件不存），从缓存原样回来时恢复原值。
 */
function keepControlsOutOfHistory() {
  const elements = [...document.querySelectorAll<HTMLFormElement>('form[data-restoring-label]')]
    .flatMap((form) => [form, ...form.elements])
    .map((element) => [element, element.getAttribute('autocomplete')] as const)
  for (const [element] of elements) element.setAttribute('autocomplete', 'off')
  return () => {
    for (const [element, value] of elements)
      if (value === null) element.removeAttribute('autocomplete')
      else element.setAttribute('autocomplete', value)
  }
}

/** 页面从浏览器缓存原样回来：内容还在页面上，同样核对；核对期间与对不上时先遮住正文（app.css） */
let stopWatching = () => {}
function watchCachedReturn(id: string, restoreControls: () => void) {
  stopWatching()
  const onPageShow = async (event: PageTransitionEvent) => {
    if (!event.persisted) return
    stopWatching()
    restoreControls()
    const { dataset } = document.documentElement
    const record = recordById(id)
    if (record && recordUsable(record)) {
      if (record.userId === null) return
      dataset.checkingReturn = ''
      if (await isAccount(record.userId, reloadViewer())) {
        delete dataset.checkingReturn
        return
      }
    }
    dataset.checkingReturn = ''
    dropRecord(id)
    // 标识还在 history.state 里而记录已删：重新加载后按「对不上」处理，显示正常表单
    window.location.reload()
  }
  window.addEventListener('pageshow', onPageShow)
  stopWatching = () => window.removeEventListener('pageshow', onPageShow)
}

/** 开始一次恢复：从这时起记下访客是否自己操作过（服务端输出的页面已由 RESTORING_SCRIPT 更早记起） */
export function beginReturn(target: ReturnTarget) {
  if (!returning)
    for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown', 'mousedown'])
      window.addEventListener(
        type,
        () => {
          document.documentElement.dataset.visitorMoved = ''
        },
        { once: true, passive: true, capture: true },
      )
  returning = target
}

/** 正在回到哪一处；不是回来的访问、或已经带到位后为 null */
export const unlockReturnTarget = () => returning

/** 已带到位，或访客重新提交了表单：之后的滚动照常。标识与记录一并去掉，刷新页面不会再恢复一次 */
export function endUnlockReturn() {
  returning = null
  opened = null
  forgetMarker()
}

/** 回来途中访客已自己操作（滚动、滑动、按键、点按）：整次恢复都不再替访客移动 */
export const visitorMoved = () => 'visitorMoved' in document.documentElement.dataset

/** 结果出现后把结果区滚到视口（手机上结果在表单下方）；减少动态效果时直接跳转 */
export function scrollToResult(blockId = 'result') {
  if (returning && visitorMoved()) return
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  document.getElementById(blockId)?.scrollIntoView({
    // 回来时随后就要到解锁区，直接跳转，不先滑一段
    behavior: reduce || returning ? 'auto' : 'smooth',
    block: 'start',
  })
}
