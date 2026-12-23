import { createCsrfMiddleware, createMiddleware, createStart } from '@tanstack/react-start'
import { holdReloadDuring } from './features/routing/chunk-reload.ts'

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

// 放在请求中间件最后，紧贴框架的函数处理（server/server-fn-guard.ts）
const serverFnGuard = createMiddleware().server(async ({ next, handlerType }) => {
  if (handlerType !== 'serverFn') return next()
  const { guardServerFnCall } = await import('./server/server-fn-guard.ts')
  return guardServerFnCall(next)
})

export const startInstance = createStart(() => ({
  // 提供自定义 Start 配置后框架不再补默认 CSRF，保留原有 server function 同源保护。
  requestMiddleware: [
    createCsrfMiddleware({ filter: (context) => context.handlerType === 'serverFn' }),
    sentryRequests,
    serverFnGuard,
  ],
  functionMiddleware: [sentryErrors],
  // 项目扩展：服务端函数请求带上访客所在页面的语言（<html lang>）。客户端跳转时地址栏先切到目标地址（如 /app/…），
  // Referer 已不是访客原来所在的公开页；会话中间件据此保留语言转到登录页（server/login-redirect.server.ts，
  // 头名即 features/i18n/auth-locale.ts 的 PAGE_LOCALE_HEADER，这里写字面量以免把该模块带进首页脚本）。
  // 后台页面的 lang 是后台界面语言（admin-preferences.tsx 标出），不发送。
  // 只在浏览器生效（服务端渲染时服务端函数直接调用，由服务端回落到 Referer）。
  serverFns: {
    // 框架总是传入它自己建的 Headers（start-client-core 的 serverFnFetcher），直接加一项
    fetch: (input, init) => {
      const { lang, dataset } = document.documentElement
      if (dataset.adminLang === undefined)
        ((init as RequestInit).headers as Headers).set('x-page-lang', lang)
      // 带令牌的页面把来源收紧到只剩域名（features/analytics/referrer-policy.ts）；同源的服务端函数仍要完整来源来判断页面语言
      const send = () =>
        fetch(input, { ...init, referrerPolicy: 'strict-origin-when-cross-origin' })
      // 写请求（保存、付款、扣积分等，都用 POST）等结果时不让自动刷新打断；接着整页跳转的用 leaveTo
      return init?.method === 'POST' ? holdReloadDuring(send) : send()
    },
  },
}))
