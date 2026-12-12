import { createRouter } from '@tanstack/react-router'
import { createIsomorphicFn } from '@tanstack/react-start'
import { RootError } from './features/app-shell/root-fallbacks.project.tsx'
import { isAppAreaPath } from './features/i18n/app-area.ts'
import { localeRewrite } from './features/i18n/routing.ts'
import {
  invalidateViewer,
  refreshViewerIfObserved,
  viewerSignedIn,
} from './features/workspace/viewer-store.ts'
import { cookieName, isLocale } from './paraglide/runtime.js'
import { routeTree } from './routeTree.gen'
import { securityNonce } from './security-context.server.ts'
import { templateConfig } from './server/template-config.ts'

const getNonce = createIsomorphicFn()
  .server(() => securityNonce())
  .client(() => undefined)

export function getRouter() {
  // 保留文件路由类型供同一源码编译；关闭模块的页面不加入运行时路由树。
  if (!templateConfig.marketing.enabled) {
    routeTree.addChildren(
      Object.values(routeTree.children ?? {}).filter(
        (route) =>
          !/^\/(?:pricing|faq|blog|docs|privacy|terms|disclaimer|refund|newsletter|waitlist|api\/(?:newsletter|waitlist)|sitemap|sitemap\.xml|robots\.txt|llms\.txt|indexnow\.txt|guides)(?:\/|$)/.test(
            route.options.path ?? '',
          ),
      ),
    )
  }
  const nonce = getNonce()
  const router = createRouter({
    routeTree,
    ...(nonce ? { ssr: { nonce } } : {}),
    scrollRestoration: true,
    // 404 由根路由的 notFoundComponent（root-fallbacks.project.tsx 的 RootNotFound）整页渲染：项目不设
    // defaultNotFoundComponent，子路由抛出的 notFound 冒泡到根路由，不在后台等布局内嵌营销页头页脚。
    // 子路由的未处理错误渲染在根布局的 Outlet 中；根路由自身的错误见 __root.tsx 的 errorComponent
    defaultErrorComponent: RootError,
    rewrite: localeRewrite,
  })
  // 从公开页客户端跳转进应用区：浏览器端的应用区按语言 Cookie 取语言，而 Cookie 是同站各标签页共用的
  // （另一个标签页可能刚写成别的语言，公开页本身也不写）。跳转开始时先写成本标签页当前页面的语言，
  // 应用区首帧就不会按别的语言渲染；最终语言仍由服务端按账号语言与入口规则决定并回写 Cookie。
  // 只在页头已读到登录状态时写：未登录访客会被转到登录页，保持原来不写 Cookie 的行为。
  if (typeof document !== 'undefined') {
    router.subscribe('onBeforeNavigate', ({ fromLocation, toLocation, pathChanged }) => {
      const lang = document.documentElement.lang
      if (
        viewerSignedIn &&
        fromLocation &&
        !isAppAreaPath(fromLocation.pathname) &&
        isAppAreaPath(toLocation.pathname) &&
        isLocale(lang)
      )
        // biome-ignore lint/suspicious/noDocumentCookie: 与 preference.ts 的 rememberLocale 写同一 Cookie；这里内联，免得把该模块带进首页脚本
        document.cookie = `${cookieName}=${lang}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`
      // 跨路径客户端导航时使访客读取失效，免得登录前缓存的未登录结果一直留到新页面
      if (fromLocation && pathChanged) invalidateViewer()
    })
    router.subscribe('onResolved', ({ fromLocation, pathChanged }) => {
      if (fromLocation && pathChanged) refreshViewerIfObserved()
    })
  }
  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
