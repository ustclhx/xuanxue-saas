import type { AnyRouter } from '@tanstack/react-router'
import { ALMANAC_DATE_PARAM } from '../east-content/almanac/paths.ts'
import type { EastContentCollection } from '../east-content/routes.ts'
import { TOJEONG_SHARE_PARAMS } from '../east-content/tojeong/paths.ts'
import { MOON_YEAR_PARAM } from '../west-content/moon/paths.ts'
import type { WestContentCollection } from '../west-content/routes.ts'

/**
 * 公开页 loader 读取查询参数的唯一入口（事项 277）。
 *
 * 预渲染页（以及按登记参数做键的边缘缓存页）对任何查询串都返回同一份 HTML，而路由按 loaderDeps 生成匹配编号：
 * 客户端水合时若把地址栏里的查询参数（`?utm_source=`、`?fbclid=`、`?x=1`，或预渲染时没有的分享参数）算进
 * loaderDeps，匹配编号就与 HTML 里服务端的编号对不上，路由丢弃服务端数据、首帧按待加载状态渲染，React 报 #418。
 *
 * 所以：
 * 1. loaderDeps 只取这里登记的参数，其余参数（统计、广告、未知参数）一律不进页面数据；登记参数保留路由解析出的原值
 *    （字符串、数字、数组或对象），出现与否、取什么值都由各页 loader 自己判断；
 * 2. 水合时取服务端渲染这份 HTML 所用的参数值（随 HTML 下发，见 dehydratePageSearch），首帧与 HTML 一致；
 * 3. 首帧之后只有当前页面用到的参数与地址栏不同（如预渲染页带分享参数打开）才按地址栏重新取数，且只取一次：
 *    路由规范化地址（百分号编码、重复键）引起的那次加载就直接按地址栏取数，不再另加一次。
 *
 * 公开路由的 loaderDeps 必须经 pageSearchDeps，由 page-search.test.ts 检查。
 */

interface PageSearchSpec {
  /** 页面读取的参数 */
  readonly keys: readonly string[]
  /** 集合内读取参数的页面（如黄历只有工具页读 `?date=`） */
  readonly when: (id: string) => boolean
}

/**
 * 各内容集合读取的查询参数。loader 只收到这里声明的键（类型见 ContentSearch），
 * 页面要读新参数先在这里声明，否则类型检查报错。
 */
const PAGE_SEARCH = {
  east: {
    almanac: { keys: [ALMANAC_DATE_PARAM], when: (id: string) => id === 'tool' },
    tojeong: { keys: TOJEONG_SHARE_PARAMS, when: (id: string) => id === 'tool' },
  },
  west: {
    // 月份页（id 非空）读 `?year=`，月相枢纽页不读
    moon: { keys: [MOON_YEAR_PARAM], when: (id: string) => id.length > 0 },
  },
} as const satisfies {
  readonly east: Partial<Record<EastContentCollection, PageSearchSpec>>
  readonly west: Partial<Record<WestContentCollection, PageSearchSpec>>
}

type Spec = typeof PAGE_SEARCH
export type PageSearchSite = keyof Spec
type KeysOf<S extends PageSearchSite, C extends keyof Spec[S]> = Spec[S][C] extends {
  readonly keys: readonly (infer K extends string)[]
}
  ? K
  : never
export type PageSearchKey = {
  [S in PageSearchSite]: { [C in keyof Spec[S]]: KeysOf<S, C> }[keyof Spec[S]]
}[PageSearchSite]

/** 路由解析查询串得到的值（默认按 JSON 解析：`?year=2027` 为数字，`?year=%5B2028%5D` 为数组） */
export type PageSearchValue =
  | string
  | number
  | boolean
  | null
  | readonly PageSearchValue[]
  | { readonly [key: string]: PageSearchValue }
/** 页面收到的登记参数：键出现表示地址里带了该参数，值为路由解析出的原值 */
export type PageSearch<K extends string = PageSearchKey> = {
  readonly [P in K]?: PageSearchValue
}
/** 某个内容集合的 loader 能读到的参数：只含它声明的键，读未声明的键在类型上写不出来 */
export type ContentSearch<S extends PageSearchSite, C extends keyof Spec[S]> = PageSearch<
  KeysOf<S, C>
>

export const PAGE_SEARCH_KEYS: readonly PageSearchKey[] = [
  ...new Set(
    Object.values(PAGE_SEARCH).flatMap((site) =>
      Object.values(site).flatMap((spec: PageSearchSpec) => spec.keys as readonly PageSearchKey[]),
    ),
  ),
]

/** 某页读取的参数；不读参数的页面为空 */
export function pageSearchKeysOf(
  site: PageSearchSite,
  route: { readonly collection: string; readonly id: string },
): readonly PageSearchKey[] {
  const spec = (PAGE_SEARCH[site] as Partial<Record<string, PageSearchSpec>>)[route.collection]
  return spec?.when(route.id) ? (spec.keys as readonly PageSearchKey[]) : []
}

/** 内容分发路由交给内容集合 loader 的参数：只含该页声明的键（调用方取，page-search 留在入口包、不另拆分包） */
export function contentSearch(
  site: PageSearchSite,
  route: { readonly collection: string; readonly id: string },
  search: PageSearch,
): PageSearch {
  return pickPageSearch(search, pageSearchKeysOf(site, route))
}

/** 只取指定的登记参数（默认全部），保留原值；未提供的键不出现，空查询串得到 `{}` */
export function pickPageSearch(
  search: Readonly<Record<string, unknown>> | undefined,
  keys: readonly PageSearchKey[] = PAGE_SEARCH_KEYS,
): PageSearch {
  const picked: Record<string, PageSearchValue> = {}
  if (!search) return picked
  for (const key of keys)
    if (search[key] !== undefined) picked[key] = search[key] as PageSearchValue
  return picked
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** 水合期间：服务端渲染当前 HTML 所用的登记参数；不再需要时为 undefined */
let renderedSearch: PageSearch | undefined

/** 公开路由的 loaderDeps：`loaderDeps: ({ search }) => pageSearchDeps(search)` */
export function pageSearchDeps(search: Readonly<Record<string, unknown>>): PageSearch {
  return renderedSearch ?? pickPageSearch(search)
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

/** 内容分发路由（$slug、$section/$item）的页面数据里带着内容路由，据此得到当前页面读取的参数 */
type ContentLoaderData = {
  readonly eastContent?: { readonly route: { readonly collection: string; readonly id: string } }
  readonly westContent?: { readonly route: { readonly collection: string; readonly id: string } }
}

function currentPageKeys(router: AnyRouter): readonly PageSearchKey[] {
  return router.state.matches.flatMap((match) => {
    const data = match.loaderData as ContentLoaderData | undefined
    if (data?.eastContent) return pageSearchKeysOf('east', data.eastContent.route)
    if (data?.westContent) return pageSearchKeysOf('west', data.westContent.route)
    return []
  })
}

/**
 * 客户端：水合匹配路由前记下服务端所用参数，首帧之后恢复按地址栏取参数。
 * - 首帧之前路由先发起了加载（规范化地址或用户已跳转）：换了页面或当前页用到的参数不同，这次加载就按地址栏取数；
 *   否则这次加载沿用服务端参数，不为当前页不用的参数重新取数；
 * - 首帧渲染完成时还没加载过：当前页用到的参数与地址栏不同才重新加载一次。
 */
export function hydratePageSearch(router: AnyRouter, data: PageSearchDehydrated | undefined) {
  const rendered = pickPageSearch(data?.pageSearch)
  renderedSearch = rendered
  const pageParamsChanged = (search: Readonly<Record<string, unknown>>) =>
    currentPageKeys(router).some((key) => !sameValue(search[key], rendered[key]))
  const release = () => {
    renderedSearch = undefined
    offLoad()
    offRendered()
  }
  const offLoad = router.subscribe('onBeforeLoad', (event) => {
    if (event.pathChanged || pageParamsChanged(event.toLocation.search)) release()
  })
  const offRendered = router.subscribe('onRendered', () => {
    const reload = pageParamsChanged(router.latestLocation.search)
    release()
    if (reload) void router.load()
  })
}
