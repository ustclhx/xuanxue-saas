import { m } from '../../../paraglide/messages.js'
import { getLocale } from '../../../paraglide/runtime.js'
import { useTool } from '../context.tsx'
import { localPageHref } from './common.tsx'

/**
 * 排盘页与日干相关概念页通往日干查询入口页的一行入口；该语言没有这一页时（简中）不渲染。
 * 标为转化入口 `data-link-zone="action"`（openspec seo-internal-linking「转化入口使用 action 区域」）：
 * 不计入正文内链数与锚文本统计，仍计入孤岛与点击深度检查；日干页回退 noindex 时也不会触发 link-to-noindex。
 */
export function DayMasterEntry() {
  const { track } = useTool()
  const href = localPageHref('day-master', getLocale())
  if (!href) return null
  return (
    <p
      data-link-zone="action"
      className="m-0 flex flex-wrap items-center gap-x-3 text-body text-ink-muted"
    >
      {m.day_master_entry_title()}
      <a
        href={href}
        onClick={() => track('tool_link_click', { target: 'day-master' })}
        className="inline-flex min-h-11 items-center text-brand-ink hover:decoration-2"
      >
        {m.day_master_entry_link()}
        <span aria-hidden="true">&nbsp;→</span>
      </a>
    </p>
  )
}
