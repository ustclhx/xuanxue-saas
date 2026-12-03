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
 * 项目扩展：服务端函数请求带上访客所在页面的语言（<html lang>）。客户端跳转时地址栏先切到目标地址（如 /app/…），
 * Referer 已不是访客原来所在的公开页；会话中间件据此保留语言转到登录页（server/login-redirect.server.ts，
 * 头名即 features/i18n/auth-locale.ts 的 PAGE_LOCALE_HEADER，这里写字面量以免把该模块带进首页脚本）。
 * 服务端渲染时也会经过这里，没有 document，头为空、由服务端回落到 Referer。
 */
const pageLocale = createMiddleware({ type: 'function' }).client(({ next }) =>
  next({ headers: { 'x-page-lang': globalThis.document?.documentElement.lang ?? '' } }),
)

export const startInstance = createStart(() => ({
  // 提供自定义 Start 配置后框架不再补默认 CSRF，保留原有 server function 同源保护。
  requestMiddleware: [
    createCsrfMiddleware({ filter: (context) => context.handlerType === 'serverFn' }),
    sentryRequests,
  ],
  functionMiddleware: [pageLocale, sentryErrors],
}))
