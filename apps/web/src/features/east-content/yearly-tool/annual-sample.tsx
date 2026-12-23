import type { SampleReportTool } from '@xuanxue/shared/analytics'
import { type MouseEvent, useCallback, useId, useRef, useState } from 'react'
import { trackEvent } from '../../analytics/track.ts'
import { secondaryButton } from '../../readings/buttons.ts'
import type { YearlyToolCopy } from './copy/types.ts'

type SampleLoader = () => Promise<string>
/** 示例报告的界面文字（东方站流年页与西方站年度报告页共用同一组键） */
export type AnnualSampleCopy = YearlyToolCopy['sample']

/**
 * 年度详批示例报告（annual-report-2027 design 决策 3、7）：正文放在 `readings/annual-samples/<kind>.<locale>.ts`
 * （东方站 annual-east、西方站 annual-west），
 * 每个文件 `export default` 一个 Markdown 字符串。用 glob 懒加载：构建时只把「哪些语言有文件」与加载函数放进页面包，
 * 正文各自成块（带可核对来源的 sourcemap），点开后才下载，不进首屏脚本，也不产生可索引的地址。某语言没有文件时不显示入口。
 */
const SAMPLES = import.meta.glob<string>('../../readings/annual-samples/annual-*.ts', {
  import: 'default',
})

export function annualSampleLoader(
  locale: string,
  kind: SampleReportTool = 'annual-east',
): SampleLoader | null {
  return SAMPLES[`../../readings/annual-samples/${kind}.${locale}.ts`] ?? null
}

type Loaded = {
  /** 正文开头的免责声明（引用块）：并入示例说明，不再单独成一块 */
  readonly disclaimer: string
  readonly source: string
  readonly markdown: typeof import('../../readings/markdown.tsx')
}

/** 拆出正文开头的引用块（线上保存报告时加的首段免责声明）；没有时原样返回 */
export function splitLeadingQuote(source: string): { quote: string; rest: string } {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  let end = 0
  while (end < lines.length && /^>/.test(lines[end] ?? '')) end += 1
  if (end === 0) return { quote: '', rest: source }
  const quote = lines
    .slice(0, end)
    .map((line) => line.replace(/^>[ \t]?/, '').trim())
    .filter(Boolean)
    .join(' ')
  return { quote, rest: lines.slice(end).join('\n').replace(/^\n+/, '') }
}
type State =
  | { readonly name: 'closed' }
  | { readonly name: 'loading' }
  | { readonly name: 'failed' }
  | { readonly name: 'open'; readonly loaded: Loaded }

/**
 * 使用者亲自点开示例报告时上报一次 `sample_report_open`。在页面组件里调用：重新提交生日会卸载并重挂示例，
 * 「本次页面访问已上报」要记在页面上才不会重复。
 */
export function useSampleOpen(tool: SampleReportTool): () => void {
  const sent = useRef(false)
  return useCallback(() => {
    if (sent.current) return
    sent.current = true
    trackEvent('sample_report_open', { tool })
  }, [tool])
}

/** 解锁卡下方的「查看完整示例报告」：点开后加载正文与渲染器，标明是虚构样例命盘生成的示例 */
export function AnnualSample({
  load,
  copy,
  onOpen,
}: {
  load: SampleLoader
  copy: AnnualSampleCopy
  /** 使用者亲自点开时调用，脚本触发的展开不调用；传 {@link useSampleOpen} 的返回值 */
  onOpen: () => void
}) {
  const [state, setState] = useState<State>({ name: 'closed' })
  const [cache, setCache] = useState<Loaded | null>(null)
  const regionId = useId()
  const open = state.name !== 'closed'

  const toggle = (event: MouseEvent) => {
    if (open) return setState({ name: 'closed' })
    // 鼠标、键盘、触屏激活按钮产生的 click 都是可信事件；脚本调用 click() 或派发的不是，不计
    if (event.isTrusted) onOpen()
    if (cache) return setState({ name: 'open', loaded: cache })
    setState({ name: 'loading' })
    Promise.all([load(), import('../../readings/markdown.tsx')]).then(
      ([raw, markdown]) => {
        const { quote, rest } = splitLeadingQuote(raw)
        const loaded = { disclaimer: quote, source: rest, markdown }
        setCache(loaded)
        setState((current) => (current.name === 'loading' ? { name: 'open', loaded } : current))
      },
      () => setState((current) => (current.name === 'loading' ? { name: 'failed' } : current)),
    )
  }

  return (
    <div className="flex flex-col gap-4" data-testid="annual-sample">
      <button
        type="button"
        className={`${secondaryButton} self-start`}
        aria-expanded={open}
        aria-controls={regionId}
        onClick={toggle}
      >
        {open ? copy.hide : copy.show}
      </button>
      <div id={regionId} hidden={!open}>
        {state.name === 'loading' && (
          <p role="status" className="m-0 text-body text-ink-muted">
            {copy.loading}
          </p>
        )}
        {state.name === 'failed' && (
          <p role="alert" className="m-0 text-body text-ink-muted">
            {copy.failed}
          </p>
        )}
        {state.name === 'open' && (
          <section
            aria-label={copy.title}
            className="flex flex-col gap-6 rounded-object bg-surface p-6 sm:p-8"
          >
            {/* 示例说明与正文开头的免责声明合成一块，面板已有底色，里面不再叠一层（设计师 2026-12-09） */}
            <div
              role="note"
              data-testid="annual-sample-notice"
              className="flex flex-col gap-2 border-line border-b pb-6 text-body"
            >
              <p className="m-0 text-ink">{copy.notice}</p>
              {state.loaded.disclaimer && (
                <p className="m-0 text-ink-muted">
                  {state.loaded.markdown.renderInline(state.loaded.disclaimer)}
                </p>
              )}
            </div>
            <state.loaded.markdown.Markdown source={state.loaded.source} />
          </section>
        )}
      </div>
    </div>
  )
}
