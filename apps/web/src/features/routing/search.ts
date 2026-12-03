// 路由 search 参数校验，不依赖 zod。路由定义里的 validateSearch 不随页面组件拆分，
// 会进入水合时立即加载的路由树分包；在这里用 zod 会把整套 zod（约 35KB gzip）带进每个页面的首屏水合。
// 默认 parseSearch 会把 `?error=123`、`?canceled=true` 解析成数字与布尔值，这里统一转回字符串；
// 转回后 TanStack Router 按 JSON 序列化字符串，规范 URL 变为 `?error=%22123%22`（访问原 URL 会被重定向到规范形式）。

/** 可选字符串参数：数字与布尔值转为字符串，其他类型或超过 max 时视为未提供 */
export function optionalString(value: unknown, max = 2048): string | undefined {
  const text = typeof value === 'number' || typeof value === 'boolean' ? String(value) : value
  return typeof text === 'string' && text.length <= max ? text : undefined
}

/** 可选枚举参数：不在 options 中时视为未提供 */
export function optionalEnum<const T extends string>(
  value: unknown,
  options: readonly T[],
): T | undefined {
  return typeof value === 'string' && (options as readonly string[]).includes(value)
    ? (value as T)
    : undefined
}

// 与 zod v4 的 z.uuid() 相同：RFC 9562 版本 1-8、变体 10xx，另接受全 0 与全 f
const UUID =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i

/** 可选 UUID 参数：不合法时视为未提供 */
export function optionalUuid(value: unknown): string | undefined {
  return typeof value === 'string' && UUID.test(value) ? value : undefined
}

/** 必填 UUID 参数：不合法时抛错，由路由的错误边界处理（与此前 zod 校验失败的行为一致） */
export function requiredUuid(value: unknown, name: string): string {
  const uuid = optionalUuid(value)
  if (uuid !== undefined) return uuid
  throw new Error(`Invalid search parameter: ${name}`)
}

/** 去掉值为 undefined 的键，返回可选键类型（与 zod 的 `.optional()` 输出一致，链接处可以不传这些参数） */
export function compactSearch<T extends Record<string, unknown>>(
  values: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>
  }
}

/**
 * 内容路由（`$slug`、`$section/$item`）的 loader 只读这些查询参数：黄历 `date`、토정비결分享 `gwae`/`year`、
 * 月相日历 `year`。loaderDeps 只取它们：带 `?utm_source=` 等无关参数打开预渲染页时，客户端的 match 与
 * 预渲染时一致、直接复用服务端数据；整串 search 作依赖会让水合失败（React #418），头部 canonical 与 hreflang 各多一份。
 * 键名写死而不引用各集合的常量，避免把集合模块带进首屏路由树；search.test.ts 校验与集合常量一致。
 */
export const CONTENT_SEARCH_KEYS = ['date', 'gwae', 'year'] as const

/** 请求是否带内容路由 loader 依赖的参数：带时预渲染页改走 SSR（features/site/static-pages.ts） */
export function hasContentSearch(search: URLSearchParams): boolean {
  return CONTENT_SEARCH_KEYS.some((key) => search.has(key))
}

export function contentLoaderDeps(
  search: Readonly<Record<string, unknown>>,
): Partial<Record<(typeof CONTENT_SEARCH_KEYS)[number], unknown>> {
  const deps: Partial<Record<(typeof CONTENT_SEARCH_KEYS)[number], unknown>> = {}
  for (const key of CONTENT_SEARCH_KEYS) if (search[key] !== undefined) deps[key] = search[key]
  return deps
}
