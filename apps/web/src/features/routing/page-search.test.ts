import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parse } from '@babel/parser'
import type { AnyRouter } from '@tanstack/react-router'
import { describe, expect, it, vi } from 'vitest'
import {
  type ContentSearch,
  dehydratePageSearch,
  hydratePageSearch,
  PAGE_SEARCH_KEYS,
  pageSearchDeps,
  pageSearchKeysOf,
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

type Node = { type: string; loc?: { start: { line: number } }; [key: string]: unknown }
const isNode = (value: unknown): value is Node =>
  !!value && typeof value === 'object' && typeof (value as Node).type === 'string'
const FUNCTION =
  /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression|ObjectMethod|ClassMethod)$/
/** 组件或 hook 的名字：函数体在渲染时执行 */
const RENDER_NAME = /^(?:[A-Z]|use[A-Z])/
/** 回调在渲染时执行的 hook */
const RENDER_CALLBACK = /^(?:useMemo|useState|useReducer|memo|forwardRef)$/

const nameOf = (node: Node | undefined) => (node?.type === 'Identifier' ? String(node.name) : '')
const calleeName = (call: Node) => {
  const callee = call.callee as Node
  return callee.type === 'MemberExpression' ? nameOf(callee.property as Node) : nameOf(callee)
}

/** 函数在渲染期执行：组件 / hook 的函数体，或 useMemo、useState 等的回调 */
function runsAtRender(fn: Node, parent: Node | undefined): boolean {
  if (fn.type === 'FunctionDeclaration') return RENDER_NAME.test(nameOf(fn.id as Node))
  if (parent?.type === 'VariableDeclarator') return RENDER_NAME.test(nameOf(parent.id as Node))
  if (parent?.type === 'CallExpression') return RENDER_CALLBACK.test(calleeName(parent))
  return false
}

/** 渲染期直接读 window.location.search 的行号（按语法树判断最近一层函数） */
function renderTimeSearchReads(source: string): number[] {
  const ast = parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'] })
  const lines: number[] = []
  const visit = (node: Node, ancestors: Node[]) => {
    const object = node.object as Node | undefined
    if (
      node.type === 'MemberExpression' &&
      nameOf(node.property as Node) === 'search' &&
      object?.type === 'MemberExpression' &&
      nameOf(object.object as Node) === 'window' &&
      nameOf(object.property as Node) === 'location'
    ) {
      const index = ancestors.findLastIndex((ancestor) => FUNCTION.test(ancestor.type))
      const fn = ancestors[index]
      if (!fn || runsAtRender(fn, ancestors[index - 1])) lines.push(node.loc?.start.line ?? 0)
    }
    for (const value of Object.values(node)) {
      for (const child of Array.isArray(value) ? value : [value])
        if (isNode(child)) visit(child, [...ancestors, node])
    }
  }
  visit(ast.program as unknown as Node, [])
  return lines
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
      '公开路由写成 `loaderDeps: ({ search }) => pageSearchDeps(search)`；页面要读新的查询参数时在 page-search.ts 的 PAGE_SEARCH 里声明',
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

  it('首帧不直接读 window.location.search：组件与 hook 函数体、useMemo / useState 初始化里都不读', () => {
    const scanned = files(join(SRC, 'features'))
      .concat(files(join(SRC, 'routes')))
      .map((path) => ({ file: relative(SRC, path), text: readFileSync(path, 'utf8') }))
      .filter(({ file }) => !SSR_ONLY.test(file))
      .filter(({ file }) => !/^features\/(?:admin|app-shell|workspace|billing|auth)\//.test(file))
      .filter(({ text }) => text.includes('location.search'))
    const found = scanned.flatMap(({ file, text }) =>
      renderTimeSearchReads(text).map((line) => `${file}:${line}`),
    )
    expect(
      found,
      '组件渲染时地址栏查询串与预渲染 HTML 不同：改到 useEffect 或事件处理里读，或经 loaderDeps（pageSearchDeps）读登记参数',
    ).toEqual([])
    // 检测本身：组件体内读取会被拦下，effect 与事件处理里的读取不误报
    expect(
      renderTimeSearchReads(`
        export function Card() {
          const a = window.location.search
          const b = useMemo(() => window.location.search, [])
          useEffect(() => { read(window.location.search) }, [])
          return <button onClick={() => go(window.location.search)} />
        }
        export const useToken = () => new URLSearchParams(window.location.search)
        function helper() { return window.location.search }
      `),
    ).toEqual([3, 4, 8])
  })

  it('统计、广告与未知参数不进页面数据；登记参数保留原值', () => {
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
    // `?year=%5B2028%5D`、`?date=%7B%7D` 由各页 loader 判断（月相取 2028 并 noindex，同改动前）
    expect(pickPageSearch({ date: { a: 1 }, year: [2028] })).toEqual({
      date: { a: 1 },
      year: [2028],
    })
    expect(PAGE_SEARCH_KEYS).toEqual(['date', 'gwae', 'year'])
  })

  it('各页只收到自己声明的参数', () => {
    expect(pageSearchKeysOf('east', { collection: 'almanac', id: 'tool' })).toEqual(['date'])
    expect(pageSearchKeysOf('east', { collection: 'almanac', id: '2027-02' })).toEqual([])
    expect(pageSearchKeysOf('east', { collection: 'tojeong', id: 'tool' })).toEqual([
      'gwae',
      'year',
    ])
    expect(pageSearchKeysOf('west', { collection: 'moon', id: 'january' })).toEqual(['year'])
    expect(pageSearchKeysOf('west', { collection: 'moon', id: '' })).toEqual([])
    expect(pageSearchKeysOf('west', { collection: 'angel-numbers', id: '000' })).toEqual([])
    const almanac: ContentSearch<'east', 'almanac'> = { date: '2027-02-04' }
    // @ts-expect-error 黄历没有声明 year：读未声明的参数在类型上写不出来
    expect(almanac.year).toBeUndefined()
  })

  it('服务端只下发登记参数，没有时不下发', () => {
    const router = (search: Record<string, unknown>) =>
      ({ state: { location: { search } } }) as unknown as AnyRouter
    expect(dehydratePageSearch(router({ utm_source: 'a', token: 'secret' }))).toBeUndefined()
    expect(dehydratePageSearch(router({ date: '2027-02-04', fbclid: 'x' }))).toEqual({
      pageSearch: { date: '2027-02-04' },
    })
  })

  describe('水合后的取数', () => {
    type Listener = (event: unknown) => void
    const setup = (route: { collection: string; id: string } | undefined, url: object) => {
      const listeners = new Map<string, Listener>()
      const load = vi.fn(async () => {})
      const router = {
        subscribe: (event: string, listener: Listener) => {
          listeners.set(event, listener)
          return () => listeners.delete(event)
        },
        load,
        latestLocation: { search: url },
        state: {
          matches: [
            { loaderData: { site: { id: 'east' } } },
            { loaderData: route ? { eastContent: { route } } : { easternTool: 'bazi' } },
          ],
        },
      } as unknown as AnyRouter
      return {
        load,
        router,
        rendered: () => listeners.get('onRendered')?.({}),
        beforeLoad: (search: object, pathChanged = false) =>
          listeners.get('onBeforeLoad')?.({ pathChanged, toLocation: { search } }),
        listening: () => listeners.size,
      }
    }
    const TOJEONG = { collection: 'tojeong', id: 'tool' }
    const share = { gwae: 111, year: 2027, utm_source: 'a' }

    it('预渲染页带分享参数打开：首帧按 HTML 所用参数，渲染后按地址栏取一次', () => {
      const t = setup(TOJEONG, share)
      hydratePageSearch(t.router, undefined)
      expect(pageSearchDeps(share)).toEqual({})
      t.rendered()
      expect(t.load).toHaveBeenCalledTimes(1)
      expect(t.listening()).toBe(0)
      expect(pageSearchDeps(share)).toEqual({ gwae: 111, year: 2027 })
    })

    it('路由规范化地址（百分号编码、重复键）的那次加载直接按地址栏取数，渲染后不再加载', () => {
      const t = setup(TOJEONG, share)
      hydratePageSearch(t.router, undefined)
      t.beforeLoad(share)
      expect(pageSearchDeps(share)).toEqual({ gwae: 111, year: 2027 })
      t.rendered()
      expect(t.load).not.toHaveBeenCalled()
    })

    it('当前页不用的参数（天使数字页的 ?year=）：不重新取数，规范化加载也沿用 HTML 所用参数', () => {
      const angel = { collection: 'angel-numbers', id: '000' }
      const t = setup(angel, { year: 2027 })
      hydratePageSearch(t.router, undefined)
      t.rendered()
      expect(t.load).not.toHaveBeenCalled()

      const u = setup(angel, { year: [2027, 2028] })
      hydratePageSearch(u.router, undefined)
      u.beforeLoad({ year: [2027, 2028] })
      expect(pageSearchDeps({ year: [2027, 2028] })).toEqual({})
      u.rendered()
      expect(u.load).not.toHaveBeenCalled()
      expect(pageSearchDeps({ year: [2027, 2028] })).toEqual({ year: [2027, 2028] })
    })

    it('首帧前已跳到别的页面：这次加载按地址栏取数', () => {
      const t = setup({ collection: 'zodiac', id: 'index' }, {})
      hydratePageSearch(t.router, undefined)
      t.beforeLoad({ date: '2027-02-04' }, true)
      expect(pageSearchDeps({ date: '2027-02-04' })).toEqual({ date: '2027-02-04' })
    })

    it('只带未知参数或 SSR 页参数与地址栏相同：不重新加载', () => {
      const t = setup(undefined, { utm_source: 'a', fbclid: 'b' })
      hydratePageSearch(t.router, undefined)
      expect(pageSearchDeps({ utm_source: 'a', fbclid: 'b' })).toEqual({})
      t.rendered()
      expect(t.load).not.toHaveBeenCalled()

      const almanac = setup({ collection: 'almanac', id: 'tool' }, { date: ['2027-02-04'] })
      hydratePageSearch(almanac.router, { pageSearch: { date: ['2027-02-04'] } })
      expect(pageSearchDeps({ date: ['2027-02-04'], utm_source: 'a' })).toEqual({
        date: ['2027-02-04'],
      })
      almanac.rendered()
      expect(almanac.load).not.toHaveBeenCalled()
    })
  })
})
