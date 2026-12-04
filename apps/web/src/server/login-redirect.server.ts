import { isRedirect, redirect } from '@tanstack/react-router'
import { getRequest } from '@tanstack/react-start/server'
import { planKey } from '../features/billing/plan-key.ts'
import { loginLocation, PAGE_LOCALE_HEADER } from '../features/i18n/auth-locale.ts'
import { optionalString } from '../features/routing/search.ts'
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
 * `buy`、`returnTo` 由路由校验后作为服务端函数的参数传来，这里按同一规则再校验一次（不信任客户端），
 * 格式不符的丢弃；没有有效的 `buy` 时不加回跳。不依赖 Referer（浏览器或隐私设置可能不发送）。
 */
export function buyReturnTo(data: unknown): string | undefined {
  const input = (data ?? {}) as { buy?: unknown; returnTo?: unknown }
  const buy = planKey(input.buy)
  if (!buy) return undefined
  const search = new URLSearchParams({ buy })
  const back = optionalString(input.returnTo, 1024)
  if (back) search.set('returnTo', back)
  return `/app?${search}`
}

/** 会话中间件转登录页的跳转（loginRedirect 生成）：整页加载、目标是登录页 */
export function isLoginRedirect(error: unknown): boolean {
  if (!isRedirect(error) || !error.options.href) return false
  return new URL(error.options.href, 'http://x').pathname.endsWith('/login')
}
