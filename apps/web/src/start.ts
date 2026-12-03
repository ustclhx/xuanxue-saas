import { createCsrfMiddleware, createMiddleware, createStart } from '@tanstack/react-start'

const sentryErrors = createMiddleware({ type: 'function' }).server(async ({ next }) => {
  try {
    return await next()
  } catch (error) {
    const { captureServerError } = await import('./server/sentry.ts')
    captureServerError(error)
    throw error
  }
})

const sentryRequests = createMiddleware().server(async ({ next }) => {
  try {
    return await next()
  } catch (error) {
    const { captureServerError } = await import('./server/sentry.ts')
    captureServerError(error)
    throw error
  }
})

/**
 * 项目扩展：服务端函数请求带上访客最近一次完成导航的页面路径。客户端跳转时地址栏先切到目标地址（如 /app/…），
 * Referer 已不是访客原来所在的公开页；会话中间件据此保留语言转到登录页（features/i18n/auth-locale.ts 的
 * PAGE_PATH_HEADER，这里写字面量以免把该模块带进首页脚本）。
 */
const pagePath = createMiddleware({ type: 'function' }).client(async ({ next }) => {
  // TanStack Router 在浏览器里挂在 window.__TSR_ROUTER__；resolvedLocation 是最近一次完成的导航（对外地址）
  // 服务端渲染时也会经过这里（服务端内部调用服务端函数），没有 window
  if (typeof window === 'undefined') return next()
  const href = (
    window as { __TSR_ROUTER__?: { state: { resolvedLocation?: { publicHref: string } } } }
  ).__TSR_ROUTER__?.state.resolvedLocation?.publicHref
  return next(href ? { headers: { 'x-page-path': href.split(/[?#]/)[0] as string } } : undefined)
})

export const startInstance = createStart(() => ({
  // 提供自定义 Start 配置后框架不再补默认 CSRF，保留原有 server function 同源保护。
  requestMiddleware: [
    createCsrfMiddleware({ filter: (context) => context.handlerType === 'serverFn' }),
    sentryRequests,
  ],
  functionMiddleware: [pagePath, sentryErrors],
}))
