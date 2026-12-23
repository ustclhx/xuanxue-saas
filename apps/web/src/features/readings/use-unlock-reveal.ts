import { type RefObject, useEffect, useRef } from 'react'
import { endUnlockReturn, unlockReturnTarget, visitorMoved } from '../tools/unlock-return.ts'

/**
 * 登录 / 付款后回到结果页（或按返回键回来）：结果恢复后，把访客要接着做的那一处带进视口并移入焦点。
 * 那一处由 `data-unlock-next`（值为滚动对齐方式）标出，焦点落在 `data-unlock-focus`，没有时落在同一元素。
 * 直接跳到位、不做滑动动画（相隔四五屏）；访客已自己滚动或按键时不动。
 * `ready`：上方的结果已经出现，位置不再变化；`busy`：还在核对或确认付款，先带到位，等有了下一步再收尾。
 */
export function useUnlockReveal(
  target: 'reading' | 'chat',
  root: RefObject<HTMLElement | null>,
  { ready, busy }: { ready: boolean; busy: boolean },
) {
  const settle = useRef<() => void>(undefined)
  useEffect(() => () => settle.current?.(), [])
  // 不设依赖：卡片内容随报价、阶段逐步出现，每次渲染后看一眼；带到位后 unlockReturnTarget 为空，不再执行
  useEffect(() => {
    if (!ready || unlockReturnTarget() !== target) return
    const next = root.current?.querySelector<HTMLElement>('[data-unlock-next]')
    if (!next) return
    // 工具页滚到结果区的动作与这里同一次渲染触发，放到下一帧，以这里为准
    const frame = requestAnimationFrame(() => {
      if (!visitorMoved()) {
        const align = () =>
          next.scrollIntoView({ block: next.dataset.unlockNext === 'start' ? 'start' : 'center' })
        align()
        settle.current?.()
        settle.current = keepAligned(align)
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

/** 上方的订阅卡、解锁卡稍后才加载出来，会把已带到位的内容挤出视口：3 秒内跟着重新对齐，访客一有动作就停 */
function keepAligned(align: () => void) {
  const observer = new ResizeObserver(() => (visitorMoved() ? stop() : align()))
  const stop = () => {
    observer.disconnect()
    window.clearTimeout(timer)
    window.removeEventListener('pointerdown', stop)
  }
  const timer = window.setTimeout(stop, 3000)
  window.addEventListener('pointerdown', stop, { once: true })
  observer.observe(document.body)
  return stop
}
