import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { AnyRouter } from '@tanstack/react-router'
import { describe, expect, it, vi } from 'vitest'
import {
  dehydratePageSearch,
  hydratePageSearch,
  pageSearchDeps,
  pickPageSearch,
} from './page-search.ts'

// 事项 277：预渲染页对任何查询串返回同一份 HTML。公开路由若把地址栏的查询参数直接算进 loaderDeps，
// 水合时匹配编号与 HTML 里服务端的不同，路由丢弃服务端数据重新渲染，React 报 #418。

const SRC = join(import.meta.dirname, '../..')
/** 只由 SSR 渲染、服务端与浏览器看到同一查询串的区域（不预渲染、不进边缘缓存） */
const SSR_ONLY = /^routes\/(?:app|admin|account|dev|api|\(auth\))\//

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return files(path)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

const publicRoutes = files(join(SRC, 'routes'))
  .map((path) => ({ file: relative(SRC, path), text: readFileSync(path, 'utf8') }))
  .filter(({ file }) => !SSR_ONLY.test(file))

/** 首帧读取地址栏查询串的组件写法：路由的 useSearch、useLocation 取 search / searchStr */
const RENDER_SEARCH = /\buseSearch\s*\(|location\)?\s*=>\s*location\.search(?:Str)?\b/

/**
 * 首帧读查询串的公开页面模块 → 为什么首帧与 HTML 一致；只许减少。
 * language-links.ts：只有登录、注册等认证页（SSR，不预渲染）把查询串带进语言链接，公开页一律为空串。
 */
const RENDER_SEARCH_EXEMPT: Record<string, string> = {
  'features/i18n/language-links.ts': '查询串只用于认证页（SSR）的语言链接，公开页不读',
}

describe('公开页查询参数（page-search.ts）', () => {
  it('公开路由的 loaderDeps 一律经 pageSearchDeps，只取登记的参数', () => {
    const wrong = publicRoutes
      .filter(({ text }) => /\bloaderDeps\s*:/.test(text))
      .filter(
        ({ text }) =>
          !/loaderDeps:\s*\(\{\s*search\s*\}\)\s*=>\s*pageSearchDeps\(search\)/.test(text),
      )
      .map(({ file }) => file)
    expect(
      wrong,
      '公开路由写成 `loaderDeps: ({ search }) => pageSearchDeps(search)`；要读新的查询参数时登记到 PAGE_SEARCH_KEYS',
    ).toEqual([])
    // 检查确实覆盖到现有的两个分发路由
    expect(publicRoutes.filter(({ text }) => text.includes('pageSearchDeps(search)')).length).toBe(
      2,
    )
  })

  it('公开页面的组件不在首帧读地址栏查询串', () => {
    const scanned = [
      ...publicRoutes,
      ...files(join(SRC, 'features'))
        .map((path) => ({ file: relative(SRC, path), text: readFileSync(path, 'utf8') }))
        .filter(
          ({ file }) => !/^features\/(?:admin|app-shell|workspace|billing|auth)\//.test(file),
        ),
    ]
    const found = scanned
      .filter(({ text }) => RENDER_SEARCH.test(text))
      .map(({ file }) => file)
      .filter((file) => !(file in RENDER_SEARCH_EXEMPT))
    expect(
      found,
      '预渲染 HTML 没有查询串：在 useEffect 里读 window.location.search，或经 loaderDeps（pageSearchDeps）读登记参数',
    ).toEqual([])
    for (const file of Object.keys(RENDER_SEARCH_EXEMPT))
      expect(RENDER_SEARCH.test(readFileSync(join(SRC, file), 'utf8')), file).toBe(true)
  })

  it('统计、广告与未知参数不进页面数据', () => {
    expect(
      pickPageSearch({
        utm_source: 'newsletter',
        utm_medium: 'email',
        fbclid: 'abc',
        gclid: 'def',
        x: 1,
      }),
    ).toEqual({})
    expect(pickPageSearch({ date: '2027-02-04', utm_source: 'a', year: 2027, gwae: 111 })).toEqual({
      date: '2027-02-04',
      year: 2027,
      gwae: 111,
    })
    expect(pickPageSearch({ date: { a: 1 }, year: ['2027'] })).toEqual({})
  })

  it('服务端只下发登记参数，没有时不下发', () => {
    const router = (search: Record<string, unknown>) =>
      ({ state: { location: { search } } }) as unknown as AnyRouter
    expect(dehydratePageSearch(router({ utm_source: 'a', token: 'secret' }))).toBeUndefined()
    expect(dehydratePageSearch(router({ date: '2027-02-04', fbclid: 'x' }))).toEqual({
      pageSearch: { date: '2027-02-04' },
    })
  })

  it('水合时按服务端所用参数匹配，首帧渲染后按地址栏重新加载', () => {
    let rendered: (() => void) | undefined
    const load = vi.fn(async () => {})
    const router = {
      subscribe: (_event: string, listener: () => void) => {
        rendered = listener
        return () => {
          rendered = undefined
        }
      },
      load,
    } as unknown as AnyRouter

    // 预渲染 HTML（无参数）带分享参数打开：首帧取 {}，渲染后重新加载一次
    hydratePageSearch(router, undefined)
    expect(pageSearchDeps({ gwae: 111, year: 2027, utm_source: 'a' })).toEqual({})
    rendered?.()
    expect(load).toHaveBeenCalledTimes(1)
    expect(pageSearchDeps({ gwae: 111, year: 2027 })).toEqual({ gwae: 111, year: 2027 })

    // 只带未知参数：登记参数与 HTML 一致，不重新加载
    load.mockClear()
    hydratePageSearch(router, undefined)
    expect(pageSearchDeps({ utm_source: 'a', fbclid: 'b' })).toEqual({})
    rendered?.()
    expect(load).not.toHaveBeenCalled()

    // SSR 页（黄历 ?date=）：服务端与地址栏相同，不重新加载
    hydratePageSearch(router, { pageSearch: { date: '2027-02-04' } })
    expect(pageSearchDeps({ date: '2027-02-04', utm_source: 'a' })).toEqual({ date: '2027-02-04' })
    rendered?.()
    expect(load).not.toHaveBeenCalled()
  })
})
