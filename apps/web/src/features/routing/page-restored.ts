import { useEffect, useRef } from 'react'

/**
 * 页面从浏览器的前进 / 后退缓存里原样恢复时调用（`pageshow` 且 `persisted`）。
 * 整页跳转前把按钮设为「跳转中」的地方用它复位（工具页的解锁流程除外，那里一律重新加载，见 tools/unlock-return.ts）：从 Google 页按返回键时，
 * 页面连同当时的状态一起回来，不会重新挂载，按钮会一直停在不可点的状态。
 */
export function usePageRestored(onRestored: () => void) {
  const latest = useRef(onRestored)
  latest.current = onRestored
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) latest.current()
    }
    window.addEventListener('pageshow', onPageShow)
    return () => window.removeEventListener('pageshow', onPageShow)
  }, [])
}
