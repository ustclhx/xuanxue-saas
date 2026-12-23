import type { BirthInput, InputIssue } from '@xuanxue/bazi'
import { useCallback, useEffect, useRef, useState } from 'react'
import { isCurrentAccount, peekViewerState } from '../../workspace/viewer-store.ts'
import { clearFormMemory, readFormMemory, writeFormMemory } from '../form-memory.ts'
import {
  keepControlsOutOfHistory,
  pageGuarded,
  scrollToResult,
  unlockReturnTarget,
} from '../unlock-return.ts'
import { useShareFragment } from '../use-share-fragment.ts'
import {
  type BirthFormValues,
  defaultBirthValues,
  fromShareInput,
  normalizeBirthValues,
  readBirthForm,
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

/** 从浏览器缓存回来核对账号的最长等待：正文这时遮着，等不到就重新加载成空白表单 */
const RECHECK_LIMIT_MS = 3_000

/**
 * 一个人的表单值：挂载后从 form-memory.ts 恢复（切页保留），变化时写回；
 * 恢复时更换 formKey，让非受控控件以新值重新挂载。
 * `remember` 为 false 时不读写浏览器存储（合盘的对方资料属于第三方个人数据，
 * content-growth-v2-tools 决策 7：默认不保存）。
 */
export function useBirthValues(
  remember: boolean,
  locale: string,
  initial?: Partial<BirthFormValues>,
) {
  // 默认值只在挂载时确定（initial 为页面常量）
  const [defaults] = useState(() => ({ ...defaultBirthValues(locale), ...initial }))
  const [values, setValues] = useState(defaults)
  const [formKey, setFormKey] = useState(0)
  /** 表单里已有访客刚填的或恢复的内容：晚到的旧资料不再覆盖 */
  const touched = useRef(false)
  /** 表单里的内容也在本标签页存着，以及它属于哪个账号（访客为 null） */
  const kept = useRef<{ userId: string | null } | null>(null)
  const restore = useCallback((next: BirthFormValues) => {
    touched.current = true
    setValues(next)
    setFormKey((key) => key + 1)
  }, [])
  const save = useCallback(
    (next: BirthFormValues) => {
      if (!remember) return
      const viewer = peekViewerState()
      // 在别人的资料上接着改仍算那个账号的；还不知道是谁时先按访客存，确认后归入（viewer-store.ts）
      const userId = kept.current?.userId ?? (viewer.status === 'signed_in' ? viewer.userId : null)
      kept.current = { userId }
      writeFormMemory(next, userId)
    },
    [remember],
  )
  const update = useCallback(
    (next: BirthFormValues) => {
      touched.current = true
      setValues(next)
      save(next)
    },
    [save],
  )
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  /** 带入上次填的：访客填的立即带入；账号填的先问服务端，是同一个账号才带入，其间与失败时都是可用的空白表单 */
  const restoreStored = useCallback(async () => {
    const memory = remember ? readFormMemory() : null
    const stored = memory && normalizeBirthValues(memory.values, defaults)
    if (!memory || !stored) return
    if (memory.userId !== null) {
      const same = await isCurrentAccount(memory.userId)
      if (!same || !mounted.current || touched.current) return
    }
    kept.current = { userId: memory.userId }
    restore(stored)
  }, [remember, defaults, restore])
  // 从出生档案填入（add-birth-profiles-daily-horoscope 6.2）：只覆盖档案里有的字段，
  // 缺失的字段保留当前输入；重新挂载控件并写回本标签页
  const current = useRef(values)
  current.current = values
  const fill = useCallback(
    (partial: Partial<BirthFormValues>) => {
      const next = { ...current.current, ...partial }
      restore(next)
      save(next)
    },
    [restore, save],
  )

  // 浏览器自己也会带回填写内容：整页从缓存原样恢复，或把控件的值随浏览记录存下。
  // 离开时遮住正文、不让它存；从缓存回来时资料还在、账号没变才显示，否则重新加载成空白表单
  useEffect(() => {
    if (!remember) return
    const { dataset } = document.documentElement
    const leave = () => {
      if (!kept.current || pageGuarded()) return
      keepControlsOutOfHistory()
      dataset.checkingReturn = ''
    }
    const back = (event: PageTransitionEvent) => {
      if (!event.persisted || !kept.current || pageGuarded()) return
      const memory = readFormMemory()
      const owner = kept.current.userId ?? memory?.userId ?? null
      const show = () => {
        delete dataset.checkingReturn
      }
      if (!memory || memory.userId !== owner) return window.location.reload()
      if (owner === null) return show()
      kept.current = { userId: owner }
      const late = new Promise<boolean>((resolve) =>
        setTimeout(() => resolve(false), RECHECK_LIMIT_MS),
      )
      void Promise.race([isCurrentAccount(owner), late]).then((same) =>
        same ? show() : window.location.reload(),
      )
    }
    window.addEventListener('pagehide', leave)
    window.addEventListener('pageshow', back)
    return () => {
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('pageshow', back)
    }
  }, [remember])
  return { values, formKey, defaults, restore, update, restoreStored, fill }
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
  const person = useBirthValues(true, locale, initial)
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

  const { restore, update, defaults, restoreStored } = person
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
      // 回来的记录对不上（换了账号、已退出、过期）：上次填的内容也不再带出
      if (refused) clearFormMemory()
      else void restoreStored()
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
