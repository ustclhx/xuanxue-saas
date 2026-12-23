import { lifePath } from '@xuanxue/numerology'
import { useRef } from 'react'
import { unlockShareOf } from '../../readings/unlock.ts'
import { setControl } from '../form-control.ts'
import type { ShareInput } from '../share.ts'
import { useShareFragment } from '../use-share-fragment.ts'
import { parseBirthDate } from './calc.ts'

/** 存在且能算出生命灵数的公历日期（2 月 30 日这类不存在的日期不算） */
function isBirthDate(value: unknown): value is string {
  const date = parseBirthDate(value)
  if (!date) return false
  try {
    lifePath(date)
    return true
  } catch {
    return false
  }
}

/**
 * 打开分享链接（`#r=`）时用其中的输入复现结果（挂载时，以及之后只改片段时，见 useShareFragment）。
 * 别处打开的 `?unlock=` 令牌同样携带分享输入，挂载时读取（完整计算器的解锁卡在结果出现后才挂载）。
 * `apply` 的第二个参数是登录 / 付款后回来时的原始输入（含姓名），见 useShareFragment。
 * `fields` 把分享输入写回表单控件（分享键 → 控件名，均为出生日期），表单与结果一致；返回的 ref 挂在包住表单的元素上。
 * 先校验 `fields` 里的全部日期：任一缺失或不存在时整条链接不用，表单与结果都不动。
 */
export function useSharedInput(
  apply: (shared: ShareInput, input?: unknown) => void,
  fields: Readonly<Record<string, string>> = {},
) {
  const area = useRef<HTMLDivElement>(null)
  const latest = useRef({ apply, fields })
  latest.current = { apply, fields }
  const use = (shared: ShareInput, input?: unknown) => {
    const entries = Object.entries(latest.current.fields)
    if (!entries.every(([key]) => isBirthDate(shared[key]))) return
    const form = area.current?.querySelector('form')
    for (const [key, name] of entries) setControl(form, name, String(shared[key]))
    latest.current.apply(shared, input)
  }
  useShareFragment(use, (refused) => {
    const shared = refused ? null : unlockShareOf(window.location.search)
    if (shared) use(shared)
  })
  return area
}
