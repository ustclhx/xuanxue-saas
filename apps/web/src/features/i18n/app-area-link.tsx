import { createLink } from '@tanstack/react-router'
import type { ComponentProps } from 'react'
import { getLocale } from '../../paraglide/runtime.js'
import { withEntryLocale } from './entry-locale.ts'

function EntryAnchor({ href, ...props }: ComponentProps<'a'>) {
  return <a {...props} href={href && withEntryLocale(href, getLocale())} />
}

/**
 * 公开页面上进入应用区（`/app…`、`/account`）的链接，用法同路由的 `<Link>`。链接地址带当前页面的语言
 * （entry-locale.ts）：新标签打开、禁用脚本或水合前点击都是整页打开，服务端只能从地址知道访客在看哪种语言。
 * 普通点击仍是站内跳转，去的是不带参数的地址。整页前往的写 `withEntryLocale(地址, 页面语言)`。
 * 公开页面有没有漏用由 app-area-link.test.ts 检查。
 */
export const AppAreaLink = createLink(EntryAnchor)
