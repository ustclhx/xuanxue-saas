import { Link } from '@tanstack/react-router'
import type { SiteId } from '@xuanxue/config'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@xuanxue/ui'
import { lazy, Suspense, useEffect, useState } from 'react'
import { m } from '../../paraglide/messages.js'
import { getLocale } from '../../paraglide/runtime.js'
import { templateConfig } from '../../server/template-config.ts'
import { pageAccountId } from '../auth/page-account.ts'
import { sessionEndMessage } from '../auth/session-end.ts'
import { usePageLocale } from '../i18n/page-locale.ts'
import { formatDisplayTime, LocalDateTime, useHydrated } from '../shared/local-date-time.tsx'
import { useSiteId } from '../site/context.tsx'
import { siteNavLocale } from '../site/site.ts'
import { AiDisclaimer } from '../tools/disclaimer.tsx'
import { TOOL_ROUTES, toolsForLocale } from '../tools/registry.ts'
import { toolHref } from '../tools/tool-href.ts'
import { secondaryButton, textLink } from './buttons.ts'
import { toTraditional } from './hant.ts'
import { Markdown, parseMarkdown, sectionId } from './markdown.tsx'
import {
  deleteReading,
  getReading,
  listReadings,
  type ReadingListItem,
  type ReadingView,
} from './readings.functions.ts'
import { readingTitle } from './title.ts'

/**
 * 应用区的详批报告（add-reading-monetization tasks.md 3.2）：列表与阅读页。
 * 报告页带 noindex（路由 head）且只有空间成员可访问（withWorkspace，非成员 404）。
 * 生成中的报告每 3 秒刷新一次，显示已写入的部分正文，直到完成或失败。
 */

const POLL_MS = 3000

// 报告追问（adopt-subject-chat-readings tasks.md 5.1）：对话组件较大，懒加载，不进入报告正文的首屏 bundle
const ReportChat = lazy(() => import('./report-chat.tsx'))

function StatusLabel({ status }: { status: ReadingView['status'] }) {
  const text =
    status === 'ready'
      ? m.readings_status_ready()
      : status === 'generating'
        ? m.readings_status_generating()
        : m.readings_status_failed()
  return (
    <span
      data-status={status}
      className="inline-flex min-h-6 items-center rounded-full bg-surface-2 px-2.5 text-caption text-ink-muted"
    >
      {text}
    </span>
  )
}

export function ReadingReportPage({ slug, initial }: { slug: string; initial: ReadingView }) {
  const [view, setView] = useState(initial)
  // 创建时间：SSR 与水合首帧按 UTC，之后切到浏览器时区，避免 React #418
  const hydrated = useHydrated()
  useEffect(() => setView(initial), [initial])
  useEffect(() => {
    if (view.status !== 'generating') return
    const timer = window.setTimeout(() => {
      getReading({ data: { slug, id: view.id } })
        .then(setView)
        .catch(() => {})
    }, POLL_MS)
    return () => window.clearTimeout(timer)
  }, [slug, view])

  // 生成中轮询到的是模型原文，与保存时同样把简体字换成繁体（已保存的正文不变）
  const content = toTraditional(view.content, view.locale)
  const contents = tableOfContents(content)
  const subsections = contents.filter((section) => section.children.length > 0)
  return (
    <article
      lang={view.locale}
      data-testid="reading-report"
      className="mx-auto flex w-full max-w-180 flex-col gap-6 pb-12"
    >
      {/*
        报告是供阅读的长文（设计稿 warm-refresh/Report{East,West}Mobile.dc.html）：标题、目录与正文放进营销作用域，
        取阅读字号（title / body / caption 角色）；应用区的框架与下方的追问对话仍用模板默认字号。
      */}
      <div data-surface="marketing" className="flex flex-col gap-6 text-body">
        <header className="flex flex-col gap-2">
          <Link to="/app/$slug/readings" params={{ slug }} className={`${textLink} self-start`}>
            ← {m.readings_report_back()}
          </Link>
          <h1 className="m-0 text-balance font-heading text-ink text-title">
            {readingTitle(view.kind, view.locale)}
          </h1>
          <p className="m-0 flex flex-wrap items-center gap-3 text-caption text-ink-subtle">
            <StatusLabel status={view.status} />
            {m.readings_report_created({ date: formatDisplayTime(view.createdAt, hydrated) })}
          </p>
        </header>
        {view.status === 'generating' && (
          <p role="status" className="m-0 rounded-field bg-surface-2 px-4 py-3 text-ink-muted">
            {m.readings_report_generating_note()}
          </p>
        )}
        {view.status === 'failed' && (
          <p
            role="alert"
            className="m-0 flex items-start gap-2.5 rounded-field bg-surface-2 px-4 py-3 text-ink"
          >
            <AlertIcon />
            {m.readings_report_failed()}
          </p>
        )}
        {view.status === 'ready' && contents.length > 2 && (
          // 目录：一行可横向滚动的章节标签；逐年小节（v4 `### 年份 干支`）列在标签行下方
          <nav
            aria-label={m.readings_report_contents()}
            className="flex flex-col gap-2 print:hidden"
          >
            <ol className="m-0 flex list-none gap-2 overflow-x-auto p-0 pb-1">
              {contents.map((section) => (
                <li key={section.id} className="shrink-0">
                  <a
                    href={`#${section.id}`}
                    className="inline-flex min-h-11 items-center rounded-field bg-surface-2 px-3.5 text-caption text-ink-muted no-underline transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2"
                  >
                    {section.text}
                  </a>
                </li>
              ))}
            </ol>
            {subsections.map((section) => (
              <ul
                key={section.id}
                aria-label={section.text}
                className="m-0 flex list-none flex-wrap gap-x-4 p-0"
              >
                {section.children.map((child) => (
                  <li key={child.id}>
                    <a
                      href={`#${child.id}`}
                      className="inline-flex min-h-11 items-center text-caption text-ink-muted"
                    >
                      {child.text}
                    </a>
                  </li>
                ))}
              </ul>
            ))}
          </nav>
        )}
        {content && <Markdown source={content} />}
        {view.status === 'ready' && (
          <div className="flex flex-col items-start gap-2 print:hidden">
            <button type="button" onClick={() => window.print()} className={secondaryButton}>
              {m.readings_report_print()}
            </button>
            <p className="m-0 text-caption text-ink-subtle">{m.readings_report_saved()}</p>
          </div>
        )}
      </div>
      {view.status === 'ready' && (
        // 标题与说明由 ReportChat 按状态渲染（对话就绪时为模板 EmbeddedChat 卡片，手机上为悬浮按钮 + 底部抽屉）
        <section
          aria-labelledby="reading-chat-title"
          data-testid="reading-chat"
          className="print:hidden"
        >
          <Suspense fallback={<ReportChatFallback />}>
            <ReportChat slug={slug} readingId={view.id} />
          </Suspense>
        </section>
      )}
      <AiDisclaimer />
    </article>
  )
}

/** 懒加载期间的占位：与对话区读取中的骨架同高，避免版面位移 */
function ReportChatFallback() {
  return <div role="status" aria-busy="true" className="min-h-40 rounded-lg bg-surface-2" />
}

/** 错误提示前的图标：danger 色只用于错误态（设计稿 site.css 的 .alert） */
function AlertIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      className="mt-1 size-5 shrink-0 text-danger"
    >
      <circle cx="10" cy="10" r="7" />
      <path d="M10 6.5v4M10 13.5v.01" />
    </svg>
  )
}

/**
 * 报告列表空态的免费工具链接：只取当前站点的工具；当前语言不属于本站（应用区语言来自用户偏好）时
 * 退回本站默认语言，避免链到另一站。
 */
export function freeToolLinks(locale: string, site: SiteId) {
  const routes = TOOL_ROUTES.filter((route) => route.site === site)
  // 另一站点的同语言（东方站 en）未发布时按本站导航语言（繁中）
  let linkLocale = siteNavLocale(site, locale, templateConfig)
  let tools = toolsForLocale(linkLocale, routes, site)
  const fallback = templateConfig.sites[site].defaultLocale
  if (tools.length === 0 && fallback) {
    linkLocale = fallback
    tools = toolsForLocale(linkLocale, routes, site)
  }
  return tools.map((tool) => ({
    id: tool.id,
    title: tool.title,
    href: toolHref(tool.path, linkLocale),
  }))
}

/**
 * 空列表的提示（product-improve-ai-content tasks.md 2.6）：本站本语言至少一种详批可用时才说
 * 「可在免费结果下方解锁」，否则只给中性说明与免费工具链接，不承诺可解锁。
 */
function EmptyReadings({ unlockable }: { unlockable: boolean }) {
  const site = useSiteId()
  if (unlockable)
    return (
      <p data-testid="readings-empty" className="m-0 text-body text-ink-muted">
        {m.readings_list_empty()}
      </p>
    )
  const links = freeToolLinks(getLocale(), site)
  return (
    <div data-testid="readings-empty" className="flex flex-col gap-3">
      <p className="m-0 text-body text-ink-muted">{m.readings_list_empty_neutral()}</p>
      {links.length > 0 && (
        <ul className="m-0 flex list-none flex-wrap gap-2.5 p-0">
          {links.map((link) => (
            <li key={link.href}>
              <a href={link.href} className={listAction}>
                {link.title}
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function ReadingsListPage({
  slug,
  initial,
  unlockable,
}: {
  slug: string
  initial: { items: readonly ReadingListItem[]; nextCursor: string | null }
  /** 当前站点与语言下至少一种详批可用；读取失败按不可用处理 */
  unlockable: boolean
}) {
  const [items, setItems] = useState(initial.items)
  const [cursor, setCursor] = useState(initial.nextCursor)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setItems(initial.items)
    setCursor(initial.nextCursor)
  }, [initial])

  const more = async () => {
    if (!cursor) return
    setBusy(true)
    try {
      const page = await listReadings({ data: { slug, cursor } })
      setItems((current) => [...current, ...page.items])
      setCursor(page.nextCursor)
    } finally {
      setBusy(false)
    }
  }
  const pageLocale = usePageLocale()
  // 删除前用 AlertDialog 确认（docs/design-system.md：不用 window.confirm）
  const [deleting, setDeleting] = useState<string | null>(null)
  const [deletingBusy, setDeletingBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const remove = async (id: string) => {
    if (deletingBusy) return
    setDeleteError(null)
    setDeletingBusy(true)
    try {
      const accountUserId = pageAccountId()
      await deleteReading({ data: { slug, id, ...(accountUserId ? { accountUserId } : {}) } })
      setItems((current) => current.filter((item) => item.id !== id))
    } catch (error) {
      setDeleteError(
        sessionEndMessage(error, pageLocale) ??
          m.readings_delete_failed({}, { locale: pageLocale }),
      )
    } finally {
      setDeletingBusy(false)
    }
  }

  return (
    <section aria-labelledby="readings-title" className="flex flex-col gap-5">
      <h2 id="readings-title" className="m-0 font-heading text-display text-ink">
        {m.readings_list_title()}
      </h2>
      <div aria-live="polite">
        {deleteError ? (
          <p
            role="alert"
            className="m-0 rounded-field bg-surface-2 px-4 py-3 text-body text-danger"
          >
            {deleteError}
          </p>
        ) : null}
      </div>
      {items.length === 0 ? (
        <EmptyReadings unlockable={unlockable} />
      ) : (
        <ul data-testid="readings-list" className="m-0 flex list-none flex-col gap-3 p-0">
          {items.map((item) => (
            <li
              key={item.id}
              data-reading-id={item.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-surface px-4 py-3"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <Link
                  to="/app/$slug/readings/$readingId"
                  params={{ slug, readingId: item.id }}
                  className="font-semibold text-ink text-title"
                >
                  {readingTitle(item.kind, item.locale)}
                </Link>
                <span className="flex flex-wrap items-center gap-2 text-caption text-ink-subtle">
                  <StatusLabel status={item.status} />
                  <LocalDateTime value={item.createdAt} />
                </span>
              </div>
              <div className="flex gap-2">
                <Link
                  to="/app/$slug/readings/$readingId"
                  params={{ slug, readingId: item.id }}
                  className={listAction}
                >
                  {m.readings_open()}
                </Link>
                {item.status !== 'generating' && (
                  <button
                    type="button"
                    disabled={deletingBusy}
                    onClick={() => setDeleting(item.id)}
                    className="min-h-11 rounded-lg px-4 text-body text-ink-muted hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {m.readings_delete()}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <button
          type="button"
          onClick={() => void more()}
          disabled={busy}
          className={`${listAction} self-start`}
        >
          {m.readings_load_more()}
        </button>
      )}
      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{m.readings_delete_confirm()}</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{m.common_cancel()}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const id = deleting
                setDeleting(null)
                if (id) void remove(id)
              }}
            >
              {m.readings_delete()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

/** 应用区列表里的次要操作：沿用模板的形状与字号，细框落在 surface 卡片上 */
const listAction =
  'inline-flex min-h-11 items-center rounded-lg border border-line-strong px-4 text-body text-ink no-underline hover:bg-surface-2'

interface ContentsEntry {
  readonly id: string
  readonly text: string
}

/**
 * 报告页目录：二级标题为章节，三级标题（v4 逐年小节 `### 年份 干支`）列在所属章节下。
 * 锚点序号与 Markdown 渲染一致，按全部标题（二、三级）计数，否则逐年小节之后的章节会跳错位置。
 */
export function tableOfContents(
  content: string,
): readonly (ContentsEntry & { readonly children: readonly ContentsEntry[] })[] {
  const sections: (ContentsEntry & { children: ContentsEntry[] })[] = []
  let index = 0
  for (const block of parseMarkdown(content)) {
    if (block.type !== 'heading') continue
    const entry = { id: sectionId(block.text, index++), text: block.text.replaceAll('*', '') }
    if (block.level === 2) sections.push({ ...entry, children: [] })
    else sections.at(-1)?.children.push(entry)
  }
  return sections
}
