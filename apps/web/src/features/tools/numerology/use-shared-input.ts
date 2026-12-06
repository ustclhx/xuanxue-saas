import { useRef } from 'react'
import { unlockShareOf } from '../../readings/unlock.ts'
import { setControl } from '../form-control.ts'
import type { ShareInput } from '../share.ts'
import { useShareFragment } from '../use-share-fragment.ts'

/**
 * 打开分享链接（`#r=`）时用其中的输入复现结果（挂载时，以及之后只改片段时，见 useShareFragment）。
 * 登录 / 支付回跳的 `?unlock=` 令牌同样携带分享输入，挂载时读取（完整计算器的解锁卡在结果出现后才挂载）。
 * `fields` 把分享输入写回表单控件（分享键 → 控件名），表单与结果一致；返回的 ref 挂在包住表单的元素上。
 */
export function useSharedInput(
  apply: (input: ShareInput) => void,
  fields: Readonly<Record<string, string>> = {},
) {
  const area = useRef<HTMLDivElement>(null)
  const latest = useRef({ apply, fields })
  latest.current = { apply, fields }
  const use = (shared: ShareInput) => {
    const form = area.current?.querySelector('form')
    for (const [key, name] of Object.entries(latest.current.fields)) {
      const value = shared[key]
      if (typeof value === 'string') setControl(form, name, value)
    }
    latest.current.apply(shared)
  }
  useShareFragment(use, () => {
    const shared = unlockShareOf(window.location.search)
    if (shared) use(shared)
  })
  return area
}
