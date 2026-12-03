import { createFileRoute, redirect } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { planKey } from '../../features/billing/plan-key.ts'
import { compactSearch, optionalString } from '../../features/routing/search.ts'
import { withWorkspace } from '../../server/middleware.ts'

// /app 只做重定向（specs/workspace-tenancy「统一的空间 URL」）：
// 活跃空间（仍是成员时）→ 个人空间（缺失时补建）；未登录由 withSession 重定向到 /login。
// `?returnTo=` 是公开页面的购买入口：进入当前空间的计费页，支付后回到该页（决策 4）。
// `?buy=` 是定价页的积分包 key：进入计费页后直接跳转支付页；未登录时登录后回到这里继续。
const getDefaultWorkspaceSlug = createServerFn({ method: 'GET' })
  .middleware([withWorkspace])
  .handler(({ context }) => context.workspace.slug)

export const Route = createFileRoute('/app/')({
  validateSearch: (search: Record<string, unknown>) =>
    compactSearch({
      returnTo: optionalString(search.returnTo, 1024),
      buy: planKey(search.buy),
    }),
  loaderDeps: ({ search }) => ({ returnTo: search.returnTo, buy: search.buy }),
  loader: async ({ deps }) => {
    // 未登录时会话中间件整页转到登录页；购买入口的回跳地址由服务端补上（server/login-redirect.server.ts 的 buyReturnTo）
    const slug = await getDefaultWorkspaceSlug({ data: {} })
    if (deps.returnTo || deps.buy)
      throw redirect({
        to: '/app/$slug/billing',
        params: { slug },
        search: {
          ...(deps.returnTo ? { returnTo: deps.returnTo } : {}),
          ...(deps.buy ? { buy: deps.buy } : {}),
        },
      })
    throw redirect({ to: '/app/$slug', params: { slug } })
  },
})
