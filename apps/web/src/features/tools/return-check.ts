import { signOutMark } from '../i18n/home-locale.ts'
import { isCurrentAccount, peekViewerState } from '../workspace/viewer-store.ts'
import { type FormOwner, readFormMemory, trackForm } from './form-memory.ts'
import { SHARE_PARAM } from './share.ts'

/**
 * 按浏览器返回键时，页面会连同填过的内容、结果和付费内容原样回来，浏览器也会把控件里的字填回去，都不经过页面加载。
 * 有访客填写内容的页面都经这一处（openspec tool-pages「退出或换账号后按返回键」）：填写时记下是谁填的与退出编号，
 * 离开时遮住正文（app.css），从缓存回来时没退出过、账号没变才显示，否则重新加载成空白页。
 */
interface Filled extends FormOwner {
  readonly path: string
  /** 内容也在本标签页存着（form-memory.ts），以存着的为准 */
  stored?: boolean
  /** 解锁流程的页面（unlock-return.ts）：回来一律重新加载，由那里核对记录后恢复 */
  reload?: boolean
}
const page: { current: Filled | null } = { current: null }
const filled = () => (page.current?.path === window.location.pathname ? page.current : null)

/** 从缓存回来核对账号的最长等待：正文这时遮着，等不到就重新加载 */
const RECHECK_LIMIT_MS = 3_000
let watching = false

/** 页面上有了访客填的或恢复出来的内容；接着改仍算开始填的那个人的 */
export function pageFilled({ owner, ...more }: Partial<Omit<Filled, 'path'>> = {}): void {
  const mine = filled()
  if (mine) Object.assign(mine, more, owner && { owner })
  else
    page.current = {
      owner: owner ?? peekViewerState(),
      mark: signOutMark(),
      path: window.location.pathname,
      ...more,
    }
  if (watching) return
  watching = true
  trackForm(page)
  window.addEventListener('pagehide', leave)
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) back()
  })
}

function leave() {
  const mine = filled()
  if (!mine) return
  // 确认是访客填的留给浏览器填回：没有登录过，也就没有要核对的账号
  if (mine.stored || mine.reload || mine.owner.status !== 'guest') keepControlsOutOfHistory()
  document.documentElement.dataset.checkingReturn = ''
}

function back() {
  const mine = filled()
  const still = !mine || stillTheirs(mine)
  if (still instanceof Promise) void still.then((same) => settle(same, mine))
  else settle(still, mine)
}

function settle(same: boolean, mine: Filled | null) {
  if (same) {
    delete document.documentElement.dataset.checkingReturn
    return
  }
  // 结果写在地址里的（塔罗、流年数字）去掉再加载，否则又照地址显示出来；解锁流程的地址由那里处理
  const { pathname, search, hash } = window.location
  if (!mine?.reload && hash.includes(`${SHARE_PARAM}=`))
    window.history.replaceState(window.history.state, '', pathname + search)
  window.location.reload()
}

function stillTheirs(mine: Filled): boolean | Promise<boolean> {
  // 之后退出过、离开时还不知道是谁填的，都不再显示
  if (mine.reload || mine.mark !== signOutMark() || mine.owner.status === 'unknown') return false
  const memory = readFormMemory()
  if (mine.stored && !memory) return false
  // 访客填的，离开期间可能已归入登录的账号
  if (mine.owner.status === 'guest' && memory?.owner.status === 'signed_in')
    mine.owner = memory.owner
  if (mine.owner.status === 'guest') return true
  const { userId } = mine.owner
  if (mine.stored && (memory?.owner.status !== 'signed_in' || memory.owner.userId !== userId))
    return false
  const late = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), RECHECK_LIMIT_MS))
  return Promise.race([isCurrentAccount(userId), late])
}

/**
 * 浏览器会把输入框里的字随浏览记录存下来，回来时自己填回去，绕过上面的核对；autocomplete=off 的控件不存。
 * 关掉后不再打开：回来时页面会重新加载，新页面里是原来的设置。
 */
export function keepControlsOutOfHistory() {
  for (const form of document.querySelectorAll<HTMLFormElement>(
    'form[data-restoring-label], main form',
  ))
    for (const element of [form, ...form.elements]) element.setAttribute('autocomplete', 'off')
}
