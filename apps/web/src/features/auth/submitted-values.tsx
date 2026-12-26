import { useFormContext } from '@xuanxue/ui'
import { Component, type RefObject, useEffect, useRef } from 'react'

/** 点提交时屏幕上的内容，发请求前核对用；没有待发的提交时 `values` 为 null */
export interface SubmittedContent {
  values: string | null
  /** 屏幕上的内容仍是点提交时的。变了就同步进表单、作废这次提交并返回 false */
  verify(): boolean
}

/** React 更新页面之前调用：重新渲染会把没有输入事件的改动改回表单里的旧值，之后就看不出变过 */
class BeforeUpdate extends Component<{ run: () => void }> {
  override getSnapshotBeforeUpdate() {
    this.props.run()
    return null
  }
  override componentDidUpdate() {}
  override render() {
    return null
  }
}

/**
 * 发送的内容要等于屏幕上的内容。密码管理器可能直接改输入框、不发输入事件，表单里还是旧值：
 * 点提交时先把输入框的值同步进表单再校验（原生监听先于 React 的 onSubmit），之后内容变了就经 `onChange` 取消。
 * 放在登录类表单里（useAuthRequest 的 `widget`），不改全站共用的表单。
 */
export function SubmittedValues({
  content,
  inFlight,
  onChange,
}: {
  content: RefObject<SubmittedContent>
  /** 上一次提交还没结束 */
  inFlight: RefObject<Promise<void> | null>
  onChange: RefObject<() => void>
}) {
  const form = useFormContext()
  const marker = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const element = marker.current?.closest('form')
    if (!element) return
    const inputs = () => [
      ...element.querySelectorAll<HTMLInputElement>('input:not([type="hidden"])'),
    ]
    const read = () => JSON.stringify(inputs().map((input) => input.value))
    const sync = () => {
      const values: Record<string, unknown> = form.state.values
      const shown = inputs().map(({ name, value }) => ({ name, value }))
      for (const { name, value } of shown)
        if (name in values && values[name] !== value)
          form.setFieldValue(name as never, value as never)
    }
    const current = content.current
    current.verify = () => {
      if (current.values === null || current.values === read()) return true
      current.values = null
      sync()
      onChange.current()
      return false
    }
    const verify = () => void current.verify()
    const onSubmit = () => {
      // 不能换掉上一次提交要核对的内容
      if (inFlight.current) return
      sync()
      current.values = read()
    }
    element.addEventListener('submit', onSubmit)
    element.addEventListener('input', verify)
    // 失焦会让输入框重新渲染，赶在它之前核对
    element.addEventListener('focusout', verify)
    return () => {
      current.values = null
      current.verify = () => true
      element.removeEventListener('submit', onSubmit)
      element.removeEventListener('input', verify)
      element.removeEventListener('focusout', verify)
    }
  }, [form, content, inFlight, onChange])
  return (
    <>
      <span ref={marker} hidden />
      <BeforeUpdate run={() => content.current.verify()} />
    </>
  )
}
