import type { AnyRouter } from '@tanstack/react-router'

/**
 * 公开页 loader 读取查询参数的唯一入口（事项 277）。
 *
 * 预渲染页（以及按登记参数做键的边缘缓存页）对任何查询串都返回同一份 HTML，而路由按 loaderDeps 生成匹配编号：
 * 客户端水合时若把地址栏里的查询参数（`?utm_source=`、`?fbclid=`、`?x=1`，或预渲染时没有的分享参数）算进
 * loaderDeps，匹配编号就与 HTML 里服务端的编号对不上，路由丢弃服务端数据、首帧按待加载状态渲染，React 报 #418。
 *
 * 所以：
 * 1. loaderDeps 只取这里登记的参数，其余参数（统计、广告、未知参数）一律不进页面数据；
 * 2. 水合时取服务端渲染这份 HTML 所用的参数值（随 HTML 下发，见 dehydratePageSearch），首帧与 HTML 一致；
 * 3. 首帧渲染完成后（onRendered）若地址栏的登记参数与之不同（如预渲染页带分享参数打开），再按地址栏重新加载一次。
 *
 * 公开路由的 loaderDeps 必须经 pageSearchDeps，由 page-search.test.ts 检查。
 */
export const PAGE_SEARCH_KEYS = [
  // 黄历 / 農民曆工具页的参考日期（east-content/almanac）
  'date',
  // 토정비결分享参数（east-content/tojeong/paths.ts TOJEONG_SHARE_PARAMS）；月相月份页的年份（west-content/moon）
  'gwae',
  'year',
] as const

/** 登记参数的值：路由默认解析会把 `?date=2026` 解析成数字；对象、数组等其他形态视为未提供 */
export type PageSearchValue = string | number | boolean
export type PageSearch = Partial<Record<(typeof PAGE_SEARCH_KEYS)[number], PageSearchValue>>

const isPageSearchValue = (value: unknown): value is PageSearchValue =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'

/** 只取登记的参数；未提供的键不出现，空查询串得到 `{}` */
export function pickPageSearch(search: Readonly<Record<string, unknown>> | undefined): PageSearch {
  const picked: PageSearch = {}
  if (!search) return picked
  for (const key of PAGE_SEARCH_KEYS) {
    const value = search[key]
    if (isPageSearchValue(value)) picked[key] = value
  }
  return picked
}

const samePageSearch = (a: PageSearch, b: PageSearch) =>
  PAGE_SEARCH_KEYS.every((key) => a[key] === b[key])

/** 客户端水合期间：服务端渲染当前 HTML 所用的登记参数；水合结束后为 undefined */
let renderedSearch: PageSearch | undefined
/** 水合期间是否有路由的登记参数与地址栏不同（首帧渲染完成后需按地址栏重新加载） */
let renderedSearchStale = false

/** 公开路由的 loaderDeps：`loaderDeps: ({ search }) => pageSearchDeps(search)` */
export function pageSearchDeps(search: Readonly<Record<string, unknown>>): PageSearch {
  const current = pickPageSearch(search)
  if (!renderedSearch) return current
  if (!samePageSearch(current, renderedSearch)) renderedSearchStale = true
  return renderedSearch
}

/**
 * 随 HTML 下发的数据（router 的 dehydratedData）。没有登记参数时 dehydrate 返回 undefined，路由不写这一项，
 * 预渲染页的 HTML 与改动前逐字相同；路由类型要求对象，所以类型上 pageSearch 可省略。
 */
export type PageSearchDehydrated = { readonly pageSearch?: PageSearch }

/** 服务端：随 HTML 下发渲染所用的登记参数；没有时不下发（预渲染页 HTML 不变） */
export function dehydratePageSearch(router: AnyRouter): PageSearchDehydrated {
  const pageSearch = pickPageSearch(router.state.location.search as Record<string, unknown>)
  return (Object.keys(pageSearch).length > 0 ? { pageSearch } : undefined) as PageSearchDehydrated
}

/**
 * 客户端：水合匹配路由前记下服务端所用参数，首帧渲染完成后恢复按地址栏取参数；
 * 二者不同时重新加载一次，页面数据与 head 随即换成地址栏参数对应的内容。
 */
export function hydratePageSearch(router: AnyRouter, data: PageSearchDehydrated | undefined) {
  renderedSearch = pickPageSearch(data?.pageSearch)
  renderedSearchStale = false
  const unsubscribe = router.subscribe('onRendered', () => {
    unsubscribe()
    const stale = renderedSearchStale
    renderedSearch = undefined
    renderedSearchStale = false
    if (stale) void router.load()
  })
}
