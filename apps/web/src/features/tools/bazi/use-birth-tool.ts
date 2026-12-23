import type { BirthInput, InputIssue } from '@xuanxue/bazi'
import { useCallback, useEffect, useRef, useState } from 'react'
import { scrollToResult, unlockReturnTarget } from '../unlock-return.ts'
import { useShareFragment } from '../use-share-fragment.ts'
import {
  BIRTH_STORAGE_KEY,
  type BirthFormValues,
  defaultBirthValues,
  fromShareInput,
  loadBirthValues,
  readBirthForm,
  saveBirthValues,
  sessionStore,
  toBirthInput,
} from './birth-form-state.ts'
import { inputIssuesOf } from './engine.ts'

export { inputIssuesOf }

export type ToolState<R> =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'invalid'; readonly issues: readonly InputIssue[] }
  | { readonly status: 'error' }
  | { readonly status: 'done'; readonly result: R }

/**
 * 一个人的表单值：挂载后从 sessionStorage 恢复（切页保留），变化时写回；
 * 恢复时更换 formKey，让非受控控件以新值重新挂载。
 * `storageKey` 为 null 时不读写浏览器存储（合盘的对方资料属于第三方个人数据，
 * content-growth-v2-tools 决策 7：默认不保存）。
 */
export function useBirthValues(
  storageKey: string | null,
  locale: string,
  initial?: Partial<BirthFormValues>,
) {
  // 默认值只在挂载时确定（initial 为页面常量）
  const [defaults] = useState(() => ({ ...defaultBirthValues(locale), ...initial }))
  const [values, setValues] = useState(defaults)
  const [formKey, setFormKey] = useState(0)
  const restore = useCallback((next: BirthFormValues) => {
    setValues(next)
    setFormKey((key) => key + 1)
  }, [])
  const update = useCallback(
    (next: BirthFormValues) => {
      setValues(next)
      if (storageKey) saveBirthValues(sessionStore(), storageKey, next)
    },
    [storageKey],
  )
  const loadStored = useCallback(
    () => (storageKey ? loadBirthValues(sessionStore(), storageKey, defaults) : null),
    [storageKey, defaults],
  )
  /** 回来的记录对不上（换了账号、已退出、过期）：上次填的内容也不再带出 */
  const clearStored = useCallback(() => {
    if (storageKey) sessionStore()?.removeItem(storageKey)
  }, [storageKey])
  // 从出生档案填入（add-birth-profiles-daily-horoscope 6.2）：只覆盖档案里有的字段，
  // 缺失的字段保留当前输入；重新挂载控件并写回 sessionStorage
  const current = useRef(values)
  current.current = values
  const fill = useCallback(
    (partial: Partial<BirthFormValues>) => {
      const next = { ...current.current, ...partial }
      restore(next)
      if (storageKey) saveBirthValues(sessionStore(), storageKey, next)
    },
    [restore, storageKey],
  )
  return { values, formKey, defaults, restore, update, loadStored, clearStored, fill }
}

/**
 * 单人排盘工具（八字、紫微、命盘查询、만세력）：恢复输入 → 提交 → 懒加载引擎计算 → 结果或字段错误。
 * 分享链接优先于已保存的输入，并直接出结果。
 */
export function useBirthTool<R>({
  locale,
  compute,
  focusBlock,
  focusItem,
  initial,
  timeOptional = false,
}: {
  locale: string
  /** 时间留空时按「不知道时辰」计算，不要求勾选（日干查询页：日柱只看日期） */
  timeOptional?: boolean
  /** 页面级默认值（如韩语页진태양시开关） */
  initial?: Partial<BirthFormValues>
  /** 新一次提交或离开页面时 signal 取消，计算可据此立即停下（流年工具结束后台线程） */
  compute: (input: BirthInput, signal: AbortSignal) => Promise<R>
  /** 概念页嵌入时提交后滚动到的区块 id */
  focusBlock?: string | undefined
  /** 空亡等概念只强调区块中的对应项 */
  focusItem?: string | undefined
}) {
  const person = useBirthValues(BIRTH_STORAGE_KEY, locale, initial)
  const [state, setState] = useState<ToolState<R>>({ status: 'idle' })
  const [submitted, setSubmitted] = useState<BirthFormValues | null>(null)
  const pendingScroll = useRef(false)

  // 各次提交与分享链接的后台计算可能乱序完成，只有最后一次可以更新结果或错误。
  const generation = useRef(0)
  // 新的计算开始或离开页面时取消上一次，不等它跑完。
  const pending = useRef<AbortController | null>(null)
  const nextSignal = useCallback(() => {
    pending.current?.abort()
    pending.current = new AbortController()
    return pending.current.signal
  }, [])
  useEffect(() => () => pending.current?.abort(), [])
  const run = useCallback(
    async (values: BirthFormValues) => {
      const id = ++generation.current
      const signal = nextSignal()
      const parsed = toBirthInput(values)
      if (!parsed.ok) {
        setState({ status: 'invalid', issues: parsed.issues })
        return
      }
      setState({ status: 'loading' })
      try {
        const result = await compute(parsed.input, signal)
        if (id !== generation.current) return
        setSubmitted(values)
        pendingScroll.current = true
        setState({ status: 'done', result })
      } catch (error) {
        if (id !== generation.current || signal.aborted) return
        const issues = inputIssuesOf(error)
        setState(issues ? { status: 'invalid', issues } : { status: 'error' })
      }
    },
    [compute, nextSignal],
  )

  useEffect(() => {
    if (state.status !== 'done' || !pendingScroll.current) return
    pendingScroll.current = false
    scrollToResult(focusBlock)
    if (!focusBlock) return
    const target = document.getElementById(focusItem ?? focusBlock)
    if (!target) return
    target.dataset.conceptFocus = 'true'
    target.classList.add('outline-2', 'outline-brand', 'outline-offset-4')
    return () => {
      delete target.dataset.conceptFocus
      target.classList.remove('outline-2', 'outline-brand', 'outline-offset-4')
    }
  }, [state, focusBlock, focusItem])

  const { restore, update, defaults, loadStored, clearStored } = person
  useShareFragment(
    (shared) => {
      // 先校验并计算（含 2 月 30 日这类不存在的日期）：无效链接不改表单也不动已有结果
      const values = fromShareInput(shared, defaults)
      if (!values) return
      const parsed = toBirthInput(values)
      if (!parsed.ok) return
      // 登录 / 付款后回来：这份输入离开前已经算出过结果，先填好表单，不等排盘引擎下载
      if (unlockReturnTarget()) {
        restore(values)
        return void run(values)
      }
      const id = ++generation.current
      const signal = nextSignal()
      return compute(parsed.input, signal).then(
        (result) => {
          if (id !== generation.current) return
          restore(values)
          setSubmitted(values)
          pendingScroll.current = true
          setState({ status: 'done', result })
        },
        (error) => {
          if (id !== generation.current || signal.aborted || inputIssuesOf(error)) return
          restore(values)
          setState({ status: 'error' })
        },
      )
    },
    (refused) => {
      if (refused) return clearStored()
      const stored = loadStored()
      if (stored) restore(stored)
    },
  )

  const onChange = useCallback((data: FormData) => update(readBirthForm(data)), [update])
  const onSubmit = useCallback(
    (data: FormData) => {
      const values = readBirthForm(data)
      update(values)
      void run(timeOptional && values.time === '' ? { ...values, unknownTime: true } : values)
    },
    [update, run, timeOptional],
  )
  const issues = state.status === 'invalid' ? state.issues : []
  return { ...person, state, submitted, issues, onChange, onSubmit }
}
