import { useId, useState } from 'react'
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
  kind: 'annual-east' | 'annual-west' = 'annual-east',
): SampleLoader | null {
  return SAMPLES[`../../readings/annual-samples/${kind}.${locale}.ts`] ?? null
}

type Loaded = {
  readonly source: string
  readonly Markdown: typeof import('../../readings/markdown.tsx').Markdown
}
type State =
  | { readonly name: 'closed' }
  | { readonly name: 'loading' }
  | { readonly name: 'failed' }
  | { readonly name: 'open'; readonly loaded: Loaded }

/** 解锁卡下方的「查看完整示例报告」：点开后加载正文与渲染器，标明是虚构样例命盘生成的示例 */
export function AnnualSample({ load, copy }: { load: SampleLoader; copy: AnnualSampleCopy }) {
  const [state, setState] = useState<State>({ name: 'closed' })
  const [cache, setCache] = useState<Loaded | null>(null)
  const regionId = useId()
  const open = state.name !== 'closed'

  const toggle = () => {
    if (open) return setState({ name: 'closed' })
    if (cache) return setState({ name: 'open', loaded: cache })
    setState({ name: 'loading' })
    Promise.all([load(), import('../../readings/markdown.tsx')]).then(
      ([source, module]) => {
        const loaded = { source, Markdown: module.Markdown }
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
            <p
              role="note"
              data-testid="annual-sample-notice"
              className="m-0 rounded-field bg-surface-2 px-4 py-3 text-body text-ink"
            >
              {copy.notice}
            </p>
            <state.loaded.Markdown source={state.loaded.source} />
          </section>
        )}
      </div>
    </div>
  )
}
