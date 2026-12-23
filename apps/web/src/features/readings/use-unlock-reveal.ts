import { type RefObject, useEffect, useRef } from 'react'
import { endUnlockReturn, unlockReturnTarget, visitorMoved } from '../tools/unlock-return.ts'

/** 自动对齐从第一次带到位算起的上限；等付款到账、出报告都不重新计时 */
const ALIGN_LIMIT_MS = 15_000

/**
 * 登录 / 付款后回到结果页（或按返回键回来）：结果恢复后，把访客要接着做的那一处带进视口并移入焦点。
 * 那一处由 `data-unlock-next`（值为滚动对齐方式）标出，焦点落在 `data-unlock-focus`，没有时落在同一元素。
 * 直接跳到位、不做滑动动画（相隔四五屏）；访客自己操作过之后，整次恢复都不再滚动，也不移焦点。
 * `ready`：上方的结果已经出现，位置不再变化；`busy`：还在核对或确认付款，先带到位，等有了下一步再收尾。
 */
export function useUnlockReveal(
  target: 'reading' | 'chat',
  root: RefObject<HTMLElement | null>,
  { ready, busy }: { ready: boolean; busy: boolean },
) {
  const aligner = useRef<ReturnType<typeof keepAligned>>(undefined)
  useEffect(() => () => aligner.current?.stop(), [])
  // 不设依赖：卡片内容随报价、阶段逐步出现，每次渲染后看一眼；带到位后 unlockReturnTarget 为空，不再执行
  useEffect(() => {
    if (!ready || unlockReturnTarget() !== target) return
    const next = root.current?.querySelector<HTMLElement>('[data-unlock-next]')
    if (!next) return
    // 工具页滚到结果区的动作与这里同一次渲染触发，放到下一帧，以这里为准
    const frame = requestAnimationFrame(() => {
      if (!visitorMoved()) {
        aligner.current ??= keepAligned()
        aligner.current.align(next)
        if (!busy)
          (root.current?.querySelector<HTMLElement>('[data-unlock-focus]') ?? next).focus({
            preventScroll: true,
          })
      }
      if (!busy) endUnlockReturn()
    })
    return () => cancelAnimationFrame(frame)
  })
}

/** 上方的订阅卡、解锁卡稍后才加载出来，会把已带到位的内容挤出视口：时限内跟着重新对齐，访客一操作就停 */
function keepAligned() {
  let current: HTMLElement | null = null
  let stopped = false
  const scroll = () => {
    if (visitorMoved()) stop()
    if (!stopped)
      current?.scrollIntoView({
        block: current.dataset.unlockNext === 'start' ? 'start' : 'center',
      })
  }
  const observer = new ResizeObserver(scroll)
  const stop = () => {
    stopped = true
    observer.disconnect()
    window.clearTimeout(timer)
  }
  const timer = window.setTimeout(stop, ALIGN_LIMIT_MS)
  observer.observe(document.body)
  return {
    align(next: HTMLElement) {
      current = next
      scroll()
    },
    stop,
  }
}
