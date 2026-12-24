import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { pageFilled } from './return-check.ts'
import { readShareFragment, type ShareInput } from './share.ts'
import { finishRestoring, openUnlockReturn, type UnlockReturn } from './unlock-return.ts'

/**
 * 读取要恢复的输入：离开去登录 / 付款后回来的记录（unlock-return.ts），或分享 / 带入链接的 `#r=`。
 * 挂载时读一次；之后地址只改片段（已在本页时打开另一条 `#r=` 链接，浏览器不重新加载页面）也要照新的输入
 * 填表并出结果，否则表单停在原状态。
 * `onShared` 的第二个参数是离开前的原始输入（含不进分享链接的姓名、问题），只在核对通过的回来时有；
 * 要等计算完才能填表的返回 Promise：等它结束再去掉表单上的「正在恢复」。
 * `onNone` 只在挂载且没有可用输入时调用（恢复已保存的输入等）；`refused` 为 true 表示回来的记录对不上，
 * 不得再带出填过的内容。页内锚点等其他片段不处理。
 */
export function useShareFragment(
  onShared: (shared: ShareInput, input?: unknown) => unknown,
  onNone?: (refused: boolean) => void,
) {
  const handlers = useRef({ onShared, onNone })
  handlers.current = { onShared, onNone }
  // 与恢复出的表单值在同一次渲染里提交，中间不会露出空白表单
  const [restored, setRestored] = useState(false)
  // 解锁卡在 useEffect 里清掉 `?unlock=`，须在布局阶段先取回；只取一次（开发模式会重跑一遍，那时地址已清）
  const back = useRef<ReturnType<typeof openUnlockReturn>>(undefined)
  useLayoutEffect(() => {
    back.current ??= openUnlockReturn()
  }, [])
  useLayoutEffect(() => {
    if (restored) finishRestoring()
  }, [restored])
  useEffect(() => {
    let active = true
    const restore = (result: UnlockReturn) => {
      if (!active) return
      const { onShared, onNone } = handlers.current
      if (result.status === 'ok') return onShared(result.record.share, result.record.input)
      const shared = readShareFragment(window.location.hash)
      if (!shared) return onNone?.(result.status === 'refused')
      pageFilled()
      return onShared(shared)
    }
    const result = back.current ?? openUnlockReturn()
    const pending = result instanceof Promise ? result.then(restore) : restore(result)
    const done = () => setRestored(true)
    if (pending instanceof Promise) pending.then(done, done)
    else done()
    const onHashChange = () => {
      const next = readShareFragment(window.location.hash)
      if (!next) return
      pageFilled()
      handlers.current.onShared(next)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => {
      active = false
      window.removeEventListener('hashchange', onHashChange)
    }
  }, [])
}
