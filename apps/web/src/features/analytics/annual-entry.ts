import type { AnnualEntryPlacement } from '@xuanxue/shared/analytics'
import { keepUnsentAnnualEntry, resendUnsentAnnualEntry, trackEvent } from './track.ts'

/**
 * 年度报告页入口点击（docs/analytics.md「年度报告入口与示例」）：全站只挂一个监听，靠链接上的
 * `data-annual-entry` 识别入口，不给每个链接加组件脚本；链接仍是普通 <a>，没有脚本时照常跳转。
 * 中键点击只触发 auxclick（button 为 1），右键同样触发 auxclick，要排除。
 */
function onClick(event: MouseEvent) {
  if (event.type === 'auxclick' && event.button !== 1) return
  const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>(
    'a[data-annual-entry]',
  )
  // 年度报告页的页脚也链接本页，点它不算进入
  if (!link || link.pathname === window.location.pathname) return
  trackEvent('annual_entry_click', {
    placement: link.getAttribute('data-annual-entry') as AnnualEntryPlacement,
  })
}

/** 开始监听并补发上一页没来得及发出的点击；返回停止函数 */
export function watchAnnualEntries(): () => void {
  resendUnsentAnnualEntry()
  // 捕获阶段：组件里拦截冒泡的处理不影响统计
  document.addEventListener('click', onClick, true)
  document.addEventListener('auxclick', onClick, true)
  window.addEventListener('pagehide', keepUnsentAnnualEntry)
  return () => {
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('auxclick', onClick, true)
    window.removeEventListener('pagehide', keepUnsentAnnualEntry)
  }
}
