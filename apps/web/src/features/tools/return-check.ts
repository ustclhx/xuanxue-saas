import { signOutMark } from '../i18n/home-locale.ts'
import { isCurrentAccount, peekViewerState, RECHECK_LIMIT_MS } from '../workspace/viewer-store.ts'
import { type FormOwner, readFormMemory, trackForm } from './form-memory.ts'
import { SHARE_PARAM } from './share.ts'

/**
 * 按浏览器返回键时，页面会连同填过的内容、结果和付费内容原样回来，浏览器也会把控件里的字填回去，都不经过页面加载。
 * 有访客填写内容的页面都经这一处（openspec tool-pages「退出或换账号后按返回键」）：填写时记下是谁填的与退出编号，
 * 离开时遮住整页（app.css，含页头与弹窗），从缓存回来时没退出过、账号没变才显示，否则重新加载成空白页。
 */
interface Filled extends FormOwner {
  readonly path: string
  /** 填写时正文里的内容。它们都不在页面上了，这份登记就不再算数：站内去了别的页，或回到同一地址的全新空白页 */
  within: readonly Element[]
  /** 内容也在本标签页存着（form-memory.ts），以存着的为准 */
  stored?: boolean
  /** 解锁流程的页面（unlock-return.ts）：回来一律重新加载，由那里核对记录后恢复 */
  reload?: boolean
}
const page: { current: Filled | null } = { current: null }
function filled(): Filled | null {
  const { current } = page
  if (!current) return null
  const here = current.within.length
    ? current.within.some((element) => element.isConnected)
    : current.path === window.location.pathname
  return here ? current : null
}

/** 整页打开时地址里就带着的结果，来自站外（别人分享的链接）；从本站页面带过来的是访客自己填的，不算 */
const opened =
  typeof window === 'undefined' || document.referrer.startsWith(`${window.location.origin}/`)
    ? undefined
    : shareParts(window.location.hash).find(isShare)
function shareParts(hash: string) {
  return hash.slice(1).split('&')
}
function isShare(part: string) {
  return part.startsWith(`${SHARE_PARAM}=`)
}

let watching = false
/** 正在进行的核对；离开、或内容已不在页面上时换号，迟到的答复作废 */
let check = 0

/** 页面上有了访客填的或恢复出来的内容；接着改仍算开始填的那个人的 */
export function pageFilled({
  owner,
  ...more
}: Partial<Omit<Filled, 'path' | 'within'>> = {}): void {
  const mine = filled()
  const within = [...(document.querySelector('main')?.children ?? [])]
  if (mine) Object.assign(mine, more, { within }, owner && { owner })
  else
    page.current = {
      owner: owner ?? peekViewerState(),
      mark: signOutMark(),
      path: window.location.pathname,
      within,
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
  check++
  const mine = filled()
  if (!mine) return
  // 确认是访客填的留给浏览器填回：没有登录过，也就没有要核对的账号
  if (mine.stored || mine.reload || mine.owner.status !== 'guest') keepControlsOutOfHistory()
  document.documentElement.dataset.checkingReturn = ''
}

function show() {
  delete document.documentElement.dataset.checkingReturn
}

const historyEntry = () => window.history.state?.__TSR_key

function back() {
  const mine = filled()
  if (!mine) return show()
  const still = stillTheirs(mine)
  if (still === true) return show()
  if (still === false) return blank(mine)
  const run = ++check
  const entry = historyEntry()
  // 遮住时仍可用浏览器的前进后退在站内换页：新页面换上来就显示，这次核对作废
  const moved = new MutationObserver(() => {
    if (run === check && filled() === mine) return
    moved.disconnect()
    if (run !== check) return
    check++
    show()
  })
  moved.observe(document.body, { childList: true, subtree: true })
  void still.then((same) => {
    if (run !== check) return
    if (!same && entry !== historyEntry()) {
      // 已经换了浏览记录，新页面还没换上来：不动它的地址，再等一段；一直没换上来，页面上仍是原来的内容
      setTimeout(() => run === check && window.location.reload(), RECHECK_LIMIT_MS)
      return
    }
    moved.disconnect()
    if (same) show()
    else blank(mine)
  })
}

/** 重新加载成空白页。结果写在地址里的（塔罗、流年数字）先去掉，否则又照地址显示出来；解锁流程的地址由那里处理 */
function blank(mine: Filled) {
  const { pathname, search, hash } = window.location
  const rest = shareParts(hash).filter((part) => !isShare(part) || part === opened)
  if (!mine.reload)
    window.history.replaceState(
      window.history.state,
      '',
      pathname + search + (rest.join('&') && `#${rest.join('&')}`),
    )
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
