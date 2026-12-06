import { useEffect, useRef } from 'react'
import { readShareFragment, type ShareInput } from './share.ts'

/**
 * 读取分享 / 带入链接的 `#r=` 输入：挂载时读一次；之后地址只改片段（已在本页时打开另一条 `#r=` 链接，
 * 浏览器不重新加载页面）也要照新的输入填表并出结果，否则表单停在原状态。
 * `onNone` 只在挂载且没有可用片段时调用（恢复已保存的输入等）；页内锚点等其他片段不处理。
 */
export function useShareFragment(onShared: (shared: ShareInput) => void, onNone?: () => void) {
  const handlers = useRef({ onShared, onNone })
  handlers.current = { onShared, onNone }
  useEffect(() => {
    const shared = readShareFragment(window.location.hash)
    if (shared) handlers.current.onShared(shared)
    else handlers.current.onNone?.()
    const onHashChange = () => {
      const next = readShareFragment(window.location.hash)
      if (next) handlers.current.onShared(next)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])
}
