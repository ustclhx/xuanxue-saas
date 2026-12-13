import { useMountedRef } from '../auth/use-mounted.ts'
import { Link, useNavigate, useRouter } from '@tanstack/react-router'
import { Button, Input, Label } from '@xuanxue/ui'
import { useState } from 'react'
import { m } from '../../paraglide/messages.js'
import type { Locale } from '../../paraglide/runtime.js'
import { FormAlert } from '../auth/auth-layout.tsx'
import { pageAccountId } from '../auth/page-account.ts'
import { sessionEndMessage } from '../auth/session-end.ts'
import { usePageLocale } from '../i18n/page-locale.ts'
import { HydratedControls } from '../workspace/components.tsx'
import { CONVERSATION_TITLE_LENGTH, conversationTitle } from './conversation.ts'
import {
  createConversation,
  type listConversations,
  renameConversation,
  setConversationArchived,
} from './conversations.functions.ts'

type ConversationListPage = Awaited<ReturnType<typeof listConversations>>
type ConversationItem = ConversationListPage['active'][number]

const LIST_ERRORS: Record<string, (locale: Locale) => string> = {
  WORKSPACE_READ_ONLY: (locale) => m.conversation_error_workspace_read_only({}, { locale }),
  NOT_FOUND: (locale) => m.conversation_error_not_found({}, { locale }),
}
const listError = (code: string, locale: Locale) =>
  LIST_ERRORS[code]?.(locale) ?? m.conversation_error_unknown({}, { locale })

/** 对话列表（tasks.md 3.1）：新建、重命名、归档 / 取消归档；只列出当前用户自己的对话 */
export function ConversationList({ slug, page }: { slug: string; page: ConversationListPage }) {
  const navigate = useNavigate()
  const pageLocale = usePageLocale()
  const mounted = useMountedRef()
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  async function create() {
    setPending(true)
    setError(null)
    try {
      const accountUserId = pageAccountId()
      const result = await createConversation({
        data: { slug, ...(accountUserId ? { accountUserId } : {}) },
      })
      if (!result.ok) {
        setError(listError(result.error, pageLocale))
        return
      }
      await navigate({
        to: '/app/$slug/chat/$conversationId',
        params: { slug, conversationId: result.result.id },
      })
    } catch (err) {
      if (!mounted.current) return
      setError(sessionEndMessage(err, pageLocale) ?? listError('UNKNOWN', pageLocale))
    } finally {
      setPending(false)
    }
  }

  return (
    <HydratedControls>
      <div className="flex items-center justify-between gap-4">
        {/* 页面唯一的 h1（应用区为顶部布局，没有顶部条标题） */}
        <h1 className="text-display font-semibold">{m.ai_chat_list_title()}</h1>
        <Button disabled={pending || page.readOnly} onClick={() => void create()}>
          {m.ai_chat_new_chat()}
        </Button>
      </div>
      <FormAlert message={error} />
      <section className="grid gap-3" aria-label={m.ai_chat_conversations_label()}>
        {page.active.length === 0 ? <p>{m.ai_chat_empty_list()}</p> : null}
        <ul className="grid gap-2">
          {page.active.map((item) => (
            <ConversationRow
              key={item.id}
              slug={slug}
              item={item}
              readOnly={page.readOnly}
              onError={setError}
            />
          ))}
        </ul>
      </section>
      {page.archived.length > 0 ? (
        <section className="grid gap-3" aria-label={m.ai_chat_archived_conversations_label()}>
          <h2 className="font-semibold">{m.ai_chat_archived()}</h2>
          <ul className="grid gap-2">
            {page.archived.map((item) => (
              <ConversationRow
                key={item.id}
                slug={slug}
                item={item}
                readOnly={page.readOnly}
                onError={setError}
              />
            ))}
          </ul>
        </section>
      ) : null}
    </HydratedControls>
  )
}

function ConversationRow({
  slug,
  item,
  readOnly,
  onError,
}: {
  slug: string
  item: ConversationItem
  readOnly: boolean
  onError: (message: string | null) => void
}) {
  const router = useRouter()
  const pageLocale = usePageLocale()
  const mounted = useMountedRef()
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(item.title)
  const [pending, setPending] = useState(false)
  const name = conversationTitle(item.title)

  async function run(action: () => Promise<{ ok: true } | { ok: false; error: string }>) {
    setPending(true)
    onError(null)
    try {
      const result = await action()
      if (result.ok) {
        setEditing(false)
        await router.invalidate()
      } else onError(listError(result.error, pageLocale))
    } catch (err) {
      if (!mounted.current) return
      onError(sessionEndMessage(err, pageLocale) ?? listError('UNKNOWN', pageLocale))
    } finally {
      setPending(false)
    }
  }

  if (editing)
    return (
      <li>
        <form
          aria-label={m.ai_chat_rename_label({ name })}
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            const next = title.trim()
            if (!next) return
            const accountUserId = pageAccountId()
            void run(() =>
              renameConversation({
                data: {
                  slug,
                  conversationId: item.id,
                  title: next,
                  ...(accountUserId ? { accountUserId } : {}),
                },
              }),
            )
          }}
        >
          <p className="grid gap-1">
            <Label htmlFor={`title-${item.id}`}>{m.ai_chat_title_label()}</Label>
            <Input
              id={`title-${item.id}`}
              value={title}
              maxLength={CONVERSATION_TITLE_LENGTH}
              onChange={(event) => setTitle(event.target.value)}
            />
          </p>
          <Button type="submit" disabled={pending || !title.trim()}>
            {m.ai_chat_save()}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
            {m.ai_chat_cancel()}
          </Button>
        </form>
      </li>
    )

  return (
    <li className="flex flex-wrap items-center gap-2" aria-label={name}>
      <Link
        to="/app/$slug/chat/$conversationId"
        params={{ slug, conversationId: item.id }}
        className="mr-auto underline"
      >
        {name}
      </Link>
      {item.subjectLabel ? (
        <span
          className="rounded-full border px-2 py-0.5 text-muted-foreground text-caption"
          data-testid="conversation-subject"
        >
          {item.subjectLabel}
        </span>
      ) : null}
      {item.archived ? null : (
        <Button
          variant="outline"
          size="sm"
          disabled={pending || readOnly}
          onClick={() => {
            setTitle(item.title)
            setEditing(true)
          }}
        >
          {m.ai_chat_rename()}
        </Button>
      )}
      <Button
        variant="outline"
        size="sm"
        disabled={pending || readOnly}
        onClick={() => {
          const accountUserId = pageAccountId()
          void run(() =>
            setConversationArchived({
              data: {
                slug,
                conversationId: item.id,
                archived: !item.archived,
                ...(accountUserId ? { accountUserId } : {}),
              },
            }),
          )
        }}
      >
        {item.archived ? m.ai_chat_unarchive() : m.ai_chat_archive()}
      </Button>
    </li>
  )
}
