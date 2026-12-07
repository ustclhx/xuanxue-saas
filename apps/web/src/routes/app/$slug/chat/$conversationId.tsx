import { createFileRoute, Link, notFound, rootRouteId } from '@tanstack/react-router'
import { ChatContextSummary } from '../../../../features/ai/chat-context-summary-card.tsx'
import { ChatPage } from '../../../../features/ai/chat-page.tsx'
import { ChatPageSkeleton } from '../../../../features/ai/chat-page-skeleton.tsx'
import { getConversation } from '../../../../features/ai/conversations.functions.ts'
import { aiTextEnabled } from '../../../../features/ai/text-enabled.ts'
import { siteTitle } from '../../../../features/seo/site-title.ts'
import { m } from '../../../../paraglide/messages.js'

export const Route = createFileRoute('/app/$slug/chat/$conversationId')({
  // 文字对话关闭时整组对话页不存在（服务端入口同样 404，见 server/feature-gates.ts）
  beforeLoad: () => {
    // 用根路由的未找到页：留在空间布局里会显示「空间不存在」，让人以为整个空间不可用
    if (!aiTextEnabled()) throw notFound({ routeId: rootRouteId })
  },
  // 模型列表由对话区布局（chat/route.tsx）读取，这里沿用
  loader: async ({ params, context }) => {
    const input = { slug: params.slug, conversationId: params.conversationId }
    const page = await getConversation({ data: input })
    return { ...page, models: context.chatModels }
  },
  staleTime: 0,
  head: ({ loaderData, matches }) => ({
    meta: loaderData
      ? [{ title: siteTitle(loaderData.conversation.title || m.chat_ui_untitled(), matches) }]
      : [],
  }),
  component: ConversationPage,
  pendingComponent: ChatPageSkeleton,
  // 对话区头部即页面标题（版式取舍 2），顶部条不再显示「对话」标题；
  // 输入区贴底，顶部布局下也不显示浮动语言 / 主题控件与页末设置行，避免遮挡发送按钮（#373）
  staticData: { shellTitle: false, floatingControls: false },
  notFoundComponent: ConversationNotFound,
})

/** 顶部条不显示标题（staticData.shellTitle = false），这里是页面 h1 */
function ConversationNotFound() {
  const { slug } = Route.useParams()
  // 项目：应用区不用模板顶部条，页面标题总是 h1（与 SpacePage 一致）
  const Heading = 'h1'
  return (
    <section className="grid gap-2">
      <Heading className="text-display font-semibold">{m.chat_ui_not_found_title()}</Heading>
      <p>{m.chat_ui_not_found_body()}</p>
      <Link to="/app/$slug/chat" params={{ slug }} className="underline">
        {m.chat_ui_back_to_chats()}
      </Link>
    </section>
  )
}

function ConversationPage() {
  const page = Route.useLoaderData()
  const { slug } = Route.useParams()
  // 发布前的旧带盘对话在对话之上显示原命盘摘要（legacy-chat-context.ts）
  return (
    <div className="grid gap-4">
      {page.chatContext ? (
        // 与对话页 720px 消息列对齐
        <div className="mx-auto w-full min-w-0 max-w-180">
          <ChatContextSummary context={page.chatContext} />
        </div>
      ) : null}
      <ChatPage
        key={page.conversation.id}
        slug={slug}
        conversation={page.conversation}
        storedMessages={page.messages}
        models={page.models}
        readOnly={page.readOnly}
        initialFeedback={page.feedback}
      />
    </div>
  )
}
