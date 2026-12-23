import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { readShareFragment, type ShareInput } from './share.ts'
import { detectUnlockReturn, finishRestoring } from './unlock-return.ts'

/**
 * 读取分享 / 带入链接的 `#r=` 输入：挂载时读一次；之后地址只改片段（已在本页时打开另一条 `#r=` 链接，
 * 浏览器不重新加载页面）也要照新的输入填表并出结果，否则表单停在原状态。
 * `onShared` 要等计算完才能填表的返回 Promise：等它结束再去掉表单上的「正在恢复」（unlock-return.ts）。
 * `onNone` 只在挂载且没有可用片段时调用（恢复已保存的输入等）；页内锚点等其他片段不处理。
 */
export function useShareFragment(onShared: (shared: ShareInput) => unknown, onNone?: () => void) {
  const handlers = useRef({ onShared, onNone })
  handlers.current = { onShared, onNone }
  useLayoutEffect(() => detectUnlockReturn(), [])
  // 与恢复出的表单值在同一次渲染里提交，中间不会露出空白表单
  const [restored, setRestored] = useState(false)
  useLayoutEffect(() => {
    if (restored) finishRestoring()
  }, [restored])
  useEffect(() => {
    const shared = readShareFragment(window.location.hash)
    const pending = shared ? handlers.current.onShared(shared) : handlers.current.onNone?.()
    const done = () => setRestored(true)
    if (pending instanceof Promise) pending.then(done, done)
    else done()
    const onHashChange = () => {
      const next = readShareFragment(window.location.hash)
      if (next) handlers.current.onShared(next)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])
}
