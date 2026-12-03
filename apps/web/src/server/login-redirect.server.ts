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
