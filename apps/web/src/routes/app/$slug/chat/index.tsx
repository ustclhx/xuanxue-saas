import { createFileRoute, notFound, rootRouteId } from '@tanstack/react-router'
import { ChatUnavailable } from '../../../../features/ai/chat-unavailable.tsx'
import { ConversationList } from '../../../../features/ai/conversation-list.tsx'
import { listConversations } from '../../../../features/ai/conversations.functions.ts'
import { aiTextEnabled } from '../../../../features/ai/text-enabled.ts'
import { siteTitle } from '../../../../features/seo/site-title.ts'
import { m } from '../../../../paraglide/messages.js'

export const Route = createFileRoute('/app/$slug/chat/')({
  // 文字对话关闭时整组对话页不存在（服务端入口同样 404，见 server/feature-gates.ts）
  beforeLoad: () => {
    // 用根路由的未找到页：留在空间布局里会显示「空间不存在」，让人以为整个空间不可用
    if (!aiTextEnabled()) throw notFound({ routeId: rootRouteId })
  },
  loader: async ({ params, context }) => {
    if (context.chatModels.length === 0) return { kind: 'unavailable' as const }
    return { kind: 'list' as const, page: await listConversations({ data: { slug: params.slug } }) }
  },
  staleTime: 0,
  head: ({ matches }) => ({ meta: [{ title: siteTitle(m.ai_chat_list_title(), matches) }] }),
  component: ConversationsPage,
})

function ConversationsPage() {
  const data = Route.useLoaderData()
  const { slug } = Route.useParams()
  if (data.kind === 'unavailable') return <ChatUnavailable slug={slug} />
  return <ConversationList slug={slug} page={data.page} />
}
