import type { ShareCardMeta } from './meta.ts'

/**
 * 分享页的社交预览标题（og:title、twitter:title）换成页面标题：路由 head 用 siteTitle 按当前站点加站名、按显示宽度
 * 取舍后传入，浏览器标题与社交预览用同一个标题（同一套站名与宽度规则）。
 * 单独成文件、只引类型：分享页路由会进入客户端路由表，不能把 meta.ts 背后的卡片渲染器与字体带进首页包。
 */
export function withShareTitle(meta: ShareCardMeta['meta'], title: string): ShareCardMeta['meta'] {
  return meta.map((item) =>
    item.property === 'og:title' || item.name === 'twitter:title'
      ? { ...item, content: title }
      : item,
  )
}
