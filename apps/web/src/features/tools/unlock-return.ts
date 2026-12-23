import { UNLOCK_PARAM } from '../readings/unlock-param.ts'
import { encodeShareInput, SHARE_PARAM, type ShareInput } from './share.ts'

/**
 * 从结果页去登录 / 付款再回来（事项 391）：恢复填写内容期间的「正在恢复」状态，以及恢复后把解锁区带进视口。
 *
 * 三种回来的方式：
 * - 登录 / 付款完成：地址带 `?unlock=`；
 * - 按返回键、页面重新加载：离开前 leaveForUnlock 已把输入写进当前历史记录的 `#r=`，并在 history.state 做了标记；
 * - 按返回键、命中浏览器缓存：页面原样回来，只需复位按钮（routing/page-restored.ts），不经过这里。
 */
const STATE_KEY = 'xuanxueUnlockReturn'

/**
 * 表单里的内联脚本（form.tsx 的 ToolForm，只在服务端输出）：页面脚本下载完之前就生效。
 * 地址带有要恢复的输入时给 <html> 加 `data-restoring`，表单显示「正在恢复」而不是空白默认值（app.css）；
 * 恢复完成或失败由 finishRestoring 去掉，页面脚本没能运行时 15 秒后自行退回正常表单。
 * 同时记下访客是否已自己滚动。按返回键回来时丢掉这条历史记录的旧滚动位置：结果还没出来、页面很短，照旧滚动会落到页脚。
 */
export const RESTORING_SCRIPT = `(function(w,d,s,k){if(!/[?&]${UNLOCK_PARAM}=|[#&]${SHARE_PARAM}=/.test(location.search+location.hash)||'restoring'in d)return;d.restoring='';setTimeout(function(){delete d.restoring},15e3);['wheel','touchmove','keydown'].forEach(function(t){w.addEventListener(t,function(){d.visitorMoved=''},{once:true,passive:true,capture:true})});w.addEventListener('mousedown',function(e){if(e.target==document.documentElement)d.visitorMoved=''});if(s&&s.${STATE_KEY})try{var c=JSON.parse(sessionStorage.getItem(k)||'{}');if(c[s.__TSR_key]){delete c[s.__TSR_key].window;sessionStorage.setItem(k,JSON.stringify(c))}}catch(e){}})(window,document.documentElement.dataset,history.state,'tsr-scroll-restoration-v1_3')`

export function finishRestoring() {
  delete document.documentElement.dataset.restoring
}

/** 离开结果页去登录 / 付款之前调用：按返回键回来时能恢复输入、结果和位置 */
export function leaveForUnlock(target: 'reading' | 'chat', share: ShareInput) {
  window.history.replaceState(
    { ...window.history.state, [STATE_KEY]: target },
    '',
    `${window.location.pathname}${window.location.search}#${SHARE_PARAM}=${encodeShareInput(share)}`,
  )
  // 路由在 pagehide 里把滚动交还给浏览器，返回时浏览器会先跳到旧位置（此时没有结果，那里是页脚）。
  // 这里登记得更晚、随后执行，让这条历史记录回来时停在顶部的「正在恢复」，恢复后再带到解锁区
  window.addEventListener(
    'pagehide',
    () => {
      window.history.scrollRestoration = 'manual'
    },
    { once: true },
  )
}

let returning: 'reading' | 'chat' | null = null

/**
 * 判断本次打开是不是「离开后回来」，在布局阶段调用（早于各页读取 `#r=`，也早于解锁卡清掉 `?unlock=`）。
 * `intent`：解锁卡从令牌里读出的发起入口，比地址本身更具体。
 */
export function detectUnlockReturn(intent?: 'reading' | 'chat') {
  if (intent) returning = intent
  if (returning) return
  const marked = window.history.state?.[STATE_KEY]
  if (marked === 'reading' || marked === 'chat') returning = marked
  else if (new URLSearchParams(window.location.search).has(UNLOCK_PARAM)) returning = 'reading'
}

/** 正在回到哪一处；不是回来的访问、或已经带到位后为 null */
export const unlockReturnTarget = () => returning

/** 已带到位，或访客重新提交了表单：之后的滚动照常。标记一并去掉，刷新页面不会再跳一次 */
export function endUnlockReturn() {
  returning = null
  if (!window.history.state?.[STATE_KEY]) return
  const { [STATE_KEY]: _, ...state } = window.history.state
  window.history.replaceState(state, '', window.location.href)
}

/** 回来途中访客已自己滚动或按键：页面不再替访客移动 */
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
