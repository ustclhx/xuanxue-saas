import { useRef } from 'react'
import { unlockShareOf } from '../../readings/unlock.ts'
import type { ShareInput } from '../share.ts'
import { useShareFragment } from '../use-share-fragment.ts'

/**
 * 打开分享链接（`#r=`）时用其中的输入复现结果（挂载时，以及之后只改片段时，见 useShareFragment）。
 * 登录 / 支付回跳的 `?unlock=` 令牌同样携带分享输入，挂载时读取（完整计算器的解锁卡在结果出现后才挂载）。
 */
export function useSharedInput(apply: (input: ShareInput) => void) {
  const applyRef = useRef(apply)
  applyRef.current = apply
  useShareFragment(
    (shared) => applyRef.current(shared),
    () => {
      const shared = unlockShareOf(window.location.search)
      if (shared) applyRef.current(shared)
    },
  )
}
