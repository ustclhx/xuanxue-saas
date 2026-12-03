import { redirect } from '@tanstack/react-router'
import { getRequest } from '@tanstack/react-start/server'
import { loginLocation, PAGE_LOCALE_HEADER } from '../features/i18n/auth-locale.ts'
import { getLocale } from '../paraglide/runtime.js'
import { templateConfig } from './template-config.ts'

/**
 * 跳转登录页：地址由 loginLocation 算好（保留访客当前页面的语言与站点，东方站英文转到东方站默认语言），
 * 并整页加载（reloadDocument）。客户端路由执行跳转时会按「当前所在页面」重新加语言前缀，而访客此时已在
 * 不带前缀的应用区，语言被当成英文：东方站会落到无前缀的英文登录页、显示成西方站品牌。
 * 服务端代码只经这里跳转登录页（server/login-redirect.test.ts 守住）。只在服务端函数与中间件的服务端部分调用，
 * 客户端打包时随之去掉。
 */
export function loginRedirect(returnTo?: string) {
  const request = getRequest()
  returnTo ??= buyReturnTo(request)
  return redirect({
    reloadDocument: true,
    href: loginLocation({
      requestUrl: request.url,
      pageLocale: request.headers.get(PAGE_LOCALE_HEADER),
      referer: request.headers.get('referer'),
      currentLocale: getLocale(),
      returnTo,
      config: templateConfig,
    }),
  })
}

/**
 * 定价页的购买入口 `/app?buy=<积分包>[&returnTo=…]` 未登录时，登录后回到这里继续结账（routes/app/index.tsx）。
 * 访客要打开的地址：客户端跳转时服务端函数请求（带 `x-tsr-serverFn`）的 Referer——地址栏已切到目标地址；
 * 整页打开时就是本次请求的地址。只保留 `buy` 与 `returnTo` 两个参数；回跳地址由登录页按同站规则再校验。
 * 放在服务端算，客户端不必为此带一段逻辑（首页脚本按字节计预算）。
 */
export function buyReturnTo(request: Request): string | undefined {
  const own = new URL(request.url)
  const page = request.headers.get('x-tsr-serverFn') ? request.headers.get('referer') : request.url
  if (!page) return undefined
  let url: URL
  try {
    url = new URL(page)
  } catch {
    return undefined
  }
  const buy = url.searchParams.get('buy')
  if (url.origin !== own.origin || url.pathname !== '/app' || !buy) return undefined
  const search = new URLSearchParams({ buy })
  const back = url.searchParams.get('returnTo')
  if (back) search.set('returnTo', back)
  return `/app?${search}`
}
