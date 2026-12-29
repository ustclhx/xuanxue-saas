import { Button, Textarea } from '@xuanxue/ui'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { getLocale } from '../../paraglide/runtime.js'
import { AI_PROMPT_COPY, type AiPromptCopy } from './copy.ts'
import { rememberAiPromptHandled } from './handled.ts'
import { AI_PROMPT_MAX_LENGTH } from './limits.ts'

type State = 'idle' | 'sending' | 'empty' | 'failed' | 'sent' | 'closed'

/**
 * AI 引荐问询卡片（openspec add-ai-referral-question）：与同页订阅卡同一套表面与次级按钮，主按钮只留给工具表单。
 * 问题就是文本框的标签，不用标题元素，不改变页面的标题层级；出现时不抢焦点、不滚动。
 * 提问原文只发给本站接口：不进任何统计事件，也不让会话录制看到（data-clarity-mask，
 * https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-masking ，2026-12-29 核对）。
 */
export function AiPromptCard() {
  // 按 string 用：项目可以只启用一部分语言（pnpm check:without-plugins 的配置只有英语）
  const locale: string = getLocale()
  const copy: AiPromptCopy =
    (AI_PROMPT_COPY as Partial<Record<string, AiPromptCopy>>)[locale] ?? AI_PROMPT_COPY.en
  const id = useId()
  const [text, setText] = useState('')
  const [state, setState] = useState<State>('idle')
  const section = useRef<HTMLElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const sending = useRef(false)
  const focusThanks = useRef(false)

  // 提交后表单换成感谢语：焦点原本在表单控件里时留在卡片上，键盘访客不会被丢回页首；已经移走的不拉回来
  useEffect(() => {
    if (state === 'sent' && focusThanks.current) section.current?.focus({ preventScroll: true })
  }, [state])

  if (state === 'closed') return null

  function close(byKeyboard: boolean) {
    rememberAiPromptHandled()
    // 键盘关闭后焦点回到上方的结果区，不丢到页首
    const result = byKeyboard ? document.getElementById('result') : null
    if (result) {
      result.tabIndex = -1
      result.focus({ preventScroll: true })
    }
    setState('closed')
  }

  /** 收到响应：发送途中关闭的不再打开 */
  function settle(next: 'sent' | 'failed') {
    focusThanks.current = section.current?.contains(document.activeElement) ?? false
    setState((current) => (current === 'closed' ? current : next))
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (sending.current) return
    if (!text.trim()) {
      setState('empty')
      field.current?.focus()
      return
    }
    sending.current = true
    setState('sending')
    try {
      const response = await fetch('/api/ai-prompt', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: text, locale }),
      })
      if (response.ok) rememberAiPromptHandled()
      settle(response.ok ? 'sent' : 'failed')
    } catch {
      settle('failed')
    } finally {
      sending.current = false
    }
  }

  const message =
    state === 'empty'
      ? copy.empty
      : state === 'failed'
        ? copy.failed
        : state === 'sent'
          ? copy.thanks
          : ''
  const error = state === 'empty' || state === 'failed'
  return (
    <section
      ref={section}
      data-slot="ai-prompt"
      data-clarity-mask="true"
      aria-label={copy.question}
      tabIndex={-1}
      // 韩文按词断行（与其他页的 break-keep 相同），避免在音节之间换行
      className={`flex flex-col gap-4 rounded-object bg-surface p-6 outline-none sm:p-8${locale === 'ko' ? ' break-keep' : ''}`}
    >
      {state !== 'sent' && (
        <form id={`${id}-form`} className="flex flex-col gap-3" onSubmit={submit} noValidate>
          <label htmlFor={`${id}-text`} className="font-medium text-body text-ink">
            {copy.question}
          </label>
          <Textarea
            ref={field}
            id={`${id}-text`}
            value={text}
            maxLength={AI_PROMPT_MAX_LENGTH}
            className="bg-background hover:bg-background"
            aria-describedby={`${id}-hint`}
            aria-invalid={state === 'empty' || undefined}
            // 提交中只读而不是禁用：禁用会丢掉焦点
            readOnly={state === 'sending'}
            onChange={(event) => {
              setText(event.target.value)
              if (error) setState('idle')
            }}
          />
          <p id={`${id}-hint`} className="m-0 text-caption text-ink-subtle">
            {copy.hint}
          </p>
        </form>
      )}
      <p
        role="status"
        className={
          state === 'sent'
            ? 'm-0 text-body text-ink'
            : error
              ? 'm-0 text-caption text-danger'
              : 'sr-only'
        }
      >
        {message}
      </p>
      {state !== 'sent' && (
        <div className="flex flex-wrap gap-3">
          <Button
            type="submit"
            form={`${id}-form`}
            variant="outline"
            // 与订阅卡的次级按钮同样的外框色
            className="min-h-12 rounded-full px-6 font-medium before:ring-field-border hover:before:ring-field-border"
            aria-disabled={state === 'sending'}
          >
            {state === 'sending' ? copy.submitting : copy.submit}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="min-h-12 rounded-full px-6 font-medium"
            onClick={(event) => close(event.detail === 0)}
          >
            {copy.close}
          </Button>
        </div>
      )}
    </section>
  )
}
