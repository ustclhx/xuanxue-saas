import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { withSecurityHeaders } from '../../security-headers.ts'
import { referrerPolicy, referrerPolicyHeadScript } from './referrer-policy.ts'

const RESET = '/reset-password?token=T'
const DEFAULT = 'strict-origin-when-cross-origin'

type Meta = { id: string; name: string; content: string }
/** 假的一份文档：地址栏、History 接口与 head 里的 meta */
function openDocument(path: string, origin = 'https://app.example') {
  const assign = vi.fn()
  const replace = vi.fn()
  const at = (url: string, base: string | URL) =>
    Object.assign(new URL(url, base), { assign, replace })
  const metas: Meta[] = []
  const popstate: (() => void)[] = []
  const page = {
    location: at(path, origin),
    addEventListener: (_name: string, run: () => void) => popstate.push(run),
    dispatchEvent: vi.fn(),
    history: {
      pushState: (_state: unknown, _title: string, url: string) => go(url),
      replaceState: (_state: unknown, _title: string, url: string) => go(url),
    },
  }
  const go = (url: string) => {
    page.location = at(url, page.location)
  }
  const append = (meta: Meta) => {
    metas.push(meta)
    return meta
  }
  const document = {
    getElementById: (id: string) => metas.find((meta) => meta.id === id) ?? null,
    createElement: () => ({ id: '', name: '', content: '' }),
    head: { appendChild: append },
  }
  return {
    page,
    document,
    metas,
    assign,
    replace,
    back(url: string) {
      go(url)
      for (const run of popstate) run()
    },
    policy: () => metas.map(({ name, content }) => `${name}:${content}`),
  }
}

let install: typeof import('./referrer-policy.ts')
beforeEach(async () => {
  vi.resetModules()
  install = await import('./referrer-policy.ts')
})
afterEach(() => vi.unstubAllGlobals())

function installIn(path: string, origin?: string) {
  const opened = openDocument(path, origin)
  vi.stubGlobal('window', opened.page)
  vi.stubGlobal('document', opened.document)
  install.installReferrerPolicy()
  return opened
}

it('响应头：带令牌的地址只留域名，普通地址用全站默认，上游已写的不覆盖', () => {
  const header = (path: string, headers = {}) =>
    withSecurityHeaders(headers, {
      https: true,
      referrerPolicy: referrerPolicy(new URL(path, 'https://app.example')),
    }).get('Referrer-Policy')
  expect(header(RESET)).toBe('strict-origin')
  expect(header('/zh-hant/s/sample/T')).toBe('strict-origin')
  expect(header('/pricing?utm_source=x')).toBe(DEFAULT)
  expect(header(RESET, { 'Referrer-Policy': 'no-referrer' })).toBe('no-referrer')
})

it('站内跳转：地址一变策略就跟着变，跳走后写明默认；普通页之间不插 meta', () => {
  const { page, back, policy } = installIn('/')
  page.history.pushState({}, '', '/pricing')
  expect(policy()).toEqual([])
  expect(install.documentSawTokenAddress()).toBe(false)
  page.history.pushState({}, '', RESET)
  expect(policy()).toEqual(['referrer:strict-origin'])
  expect(page.dispatchEvent).toHaveBeenCalledTimes(1)
  page.history.pushState({}, '', '/pricing')
  expect(policy()).toEqual([`referrer:${DEFAULT}`])
  back(RESET)
  expect(policy()).toEqual(['referrer:strict-origin'])
  expect(install.documentSawTokenAddress()).toBe(true)
})

it('接手时地址已带令牌（直接打开，或接手前后退、事件还没派发）：立即收紧；页面自己清掉参数后恢复默认，仍记得到过', () => {
  const { page, policy } = installIn('/numerology-calculator?unlock=T')
  expect(policy()).toEqual(['referrer:strict-origin'])
  page.history.replaceState({}, '', '/numerology-calculator')
  expect(policy()).toEqual([`referrer:${DEFAULT}`])
  expect(install.documentSawTokenAddress()).toBe(true)
})

it('水合前的内联脚本：后退就先收紧；应用接手后按地址恢复，内联脚本不再改', () => {
  const run = (path: string, openedAs = path) => {
    const opened = openDocument(path)
    runInNewContext(referrerPolicyHeadScript(), {
      window: opened.page,
      document: opened.document,
      location: opened.page.location,
      performance: { getEntriesByType: () => [{ name: `https://app.example${openedAs}` }] },
      addEventListener: opened.page.addEventListener,
    })
    return opened
  }
  // 脚本执行前（样式表还在下载）就已后退：执行时直接收紧
  expect(run(RESET, '/pricing').policy()).toEqual(['referrer:strict-origin'])
  const opened = run('/pricing#faq', '/pricing')
  expect(opened.policy()).toEqual([])
  opened.back(RESET)
  expect(opened.policy()).toEqual(['referrer:strict-origin'])
  opened.back('/pricing')
  vi.stubGlobal('window', opened.page)
  vi.stubGlobal('document', opened.document)
  install.installReferrerPolicy()
  expect(opened.policy()).toEqual([`referrer:${DEFAULT}`])
  opened.back('/faq')
  expect(opened.policy()).toEqual([`referrer:${DEFAULT}`])
})

// 两站目前都没有配置 Clarity：站内跳转照旧只改地址栏
it.each(['https://arcanumber.com', 'https://ganjiday.com'])(
  '没有插入 Clarity 脚本时跳进带令牌的地址不整页加载：%s',
  (origin) => {
    const { page, assign, replace, policy } = installIn('/tarot', origin)
    page.history.pushState({}, '', '/tarot?unlock=T')
    expect(page.location.href).toBe(`${origin}/tarot?unlock=T`)
    expect(policy()).toEqual(['referrer:strict-origin'])
    page.history.replaceState({}, '', RESET)
    expect(page.location.href).toBe(`${origin}${RESET}`)
    expect(assign).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
    expect(install.leavingForTokenAddress()).toBe(false)
  },
)

it('插入 Clarity 后：跳进带令牌的地址改为整页前往，地址栏不变；普通地址、后退照旧', () => {
  const { page, assign, replace, back, policy } = installIn('/tarot')
  install.requireFullLoadForToken()
  page.history.pushState({}, '', '/pricing')
  expect(page.location.pathname).toBe('/pricing')
  expect(assign).not.toHaveBeenCalled()

  page.history.pushState({}, '', '/pricing?unlock=T')
  expect(assign.mock.calls).toEqual([['https://app.example/pricing?unlock=T']])
  // 路由随后用同一地址再改一次：不把这次前往换成替换
  page.history.replaceState({}, '', '/pricing?unlock=T')
  expect(replace).not.toHaveBeenCalled()
  expect(page.location.href).toBe('https://app.example/pricing')
  expect(install.leavingForTokenAddress()).toBe(true)

  page.history.replaceState({}, '', RESET)
  expect(replace.mock.calls).toEqual([[`https://app.example${RESET}`]])
  expect(page.location.href).toBe('https://app.example/pricing')
  expect(page.dispatchEvent).not.toHaveBeenCalled()

  // 前往被取消后又去了普通地址；再点同一个链接仍会前往
  page.history.pushState({}, '', '/pricing#plans')
  expect(install.leavingForTokenAddress()).toBe(false)
  page.history.pushState({}, '', '/pricing?unlock=T')
  page.history.pushState({}, '', '/pricing?unlock=T')
  expect(assign).toHaveBeenCalledTimes(3)

  back(RESET)
  expect(policy()).toEqual(['referrer:strict-origin'])
  expect(page.dispatchEvent).toHaveBeenCalledTimes(1)
})
