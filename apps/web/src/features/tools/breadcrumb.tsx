import { cn } from '@xuanxue/ui'
import { m } from '../../paraglide/messages.js'

// 触屏上链接的可点高度扩到 44（20px 行高之外上 16、下 8），不占布局。上下不对称：下方离标题最近只有 8px，
// 居中扩展会盖住标题；上方是页头下的留白。
// 扩展区压在面包屑所有文字之下（after:-z-10，层叠环境由 ol 的 isolate 限定）：折行时它只接空白处的点按。
// min-h-11 不改变高度，只让 e2e/touch-hit.ts 认得出这块扩展区
const linkHitClass =
  'pointer-coarse:relative pointer-coarse:after:absolute pointer-coarse:after:-z-10 pointer-coarse:after:inset-x-0 pointer-coarse:after:-top-4 pointer-coarse:after:-bottom-2 pointer-coarse:after:min-h-11'

export interface Crumb {
  readonly name: string
  /** 省略时为当前页，不输出链接 */
  readonly href?: string
}

/**
 * 面包屑（openspec separate-landing-homepage specs/numerology-pages「数字页」，原型 ToolLifePath.dc.html）：
 * 位于 H1 之上，指向首页与父工具页；与页面 head 中的 BreadcrumbList 同一组层级。
 * data-link-zone="nav"：链接图检查把面包屑当作导航层（模板 0.7.3 docs/seo-internal-linking.md §3）。
 */
export function Breadcrumb({ items }: { items: readonly Crumb[] }) {
  return (
    <nav
      aria-label={m.tools_breadcrumb_label()}
      data-link-zone="nav"
      className="text-caption text-ink-muted"
    >
      <ol className="isolate m-0 flex list-none flex-wrap items-center gap-1.5 p-0">
        {items.map((item, index) => (
          <li key={item.name} className="flex items-center gap-1.5">
            {index > 0 && <span aria-hidden="true">›</span>}
            {item.href ? (
              <a
                href={item.href}
                className={cn('underline-offset-4 hover:text-ink hover:underline', linkHitClass)}
              >
                {item.name}
              </a>
            ) : (
              <span aria-current="page">{item.name}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  )
}
