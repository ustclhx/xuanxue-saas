import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assetRecoveryScript, RELOAD_KEY, RELOAD_WINDOW_MS } from './asset-recovery.ts'
import {
  holdReload,
  holdReloadDuring,
  installChunkReload,
  isChunkLoadError,
  leaveTo,
  reloadHeld,
} from './chunk-reload.ts'

const missing = (chunk: string) =>
  new TypeError(`Failed to fetch dynamically imported module: https://app.test/assets/${chunk}.js`)

/** 会话存储替身：fail 为 'get' / 'set' 时对应操作抛错（隐私模式、存储被禁用） */
function storage(fail?: 'get' | 'set') {
  const store = new Map<string, string>()
  return {
    store,
    api: {
      getItem: (key: string) => {
        if (fail === 'get') throw new Error('denied')
        return store.get(key) ?? null
      },
      setItem: (key: string, value: string) => {
        if (fail === 'set') throw new Error('quota')
        store.set(key, value)
      },
    } as unknown as Storage,
  }
}

/** 已水合的页面：先执行 <head> 内联的恢复脚本，再接上 chunk-reload；脚本重取立即完成 */
function page(options: { fail?: 'get' | 'set'; onLine?: boolean; pathname?: string } = {}) {
  const events = new EventTarget()
  const { store, api } = storage(options.fail)
  const location = {
    reload: vi.fn(),
    pathname: options.pathname ?? '/pricing',
    origin: 'https://app.test',
    href: 'https://app.test/pricing',
  }
  const fetched: string[] = []
  const target = {
    addEventListener: events.addEventListener.bind(events),
    sessionStorage: api,
  }
  runInNewContext(assetRecoveryScript(), {
    window: target,
    document: { documentElement: { dataset: { hydrated: '' }, innerHTML: '' } },
    location,
    navigator: { onLine: options.onLine ?? true },
    sessionStorage: api,
    performance: { getEntriesByType: () => [] },
    fetch: async (url: string) => {
      fetched.push(url)
      return { ok: true, text: async () => '' }
    },
    setTimeout: (run: () => void, ms: number) => ms === 0 && run(),
    URL,
    Date,
  })
  installChunkReload(target as never)
  return {
    store,
    location,
    fetched,
    /** Vite 预加载包装派发的事件：原错误放在 payload */
    preloadError(error: unknown) {
      const event = Object.assign(new Event('vite:preloadError', { cancelable: true }), {
        payload: error,
      })
      events.dispatchEvent(event)
      return event.defaultPrevented
    },
    /** 用户在表单字段里输入 */
    typeInForm() {
      const field = { closest: (selector: string) => (selector === 'form' ? {} : null) }
      const event = new Event('input')
      Object.defineProperty(event, 'target', { value: field })
      events.dispatchEvent(event)
    },
    /** 照搬 TanStack Router 1.170 lazyRouteComponent 的自刷判断：没有它的记录且仍识别为缺块才刷新 */
    routerWouldReload(error: Error) {
      if (!isChunkLoadError(error)) return false
      try {
        return !api.getItem(`tanstack_router_reload:${error.message}`)
      } catch {
        return true
      }
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** 等重取结束、该刷新的已经刷新 */
const settled = () => new Promise((resolve) => setImmediate(resolve))

describe('脚本分块取不到时全站只刷新一次', () => {
  it('两个不同分块先后缺失：只刷一次，之后交回原错误，路由也不会再自刷', async () => {
    const tab = page()
    const pricing = missing('pricing-1')
    expect(tab.preloadError(pricing)).toBe(true)
    await settled()
    expect(tab.location.reload).toHaveBeenCalledOnce()
    // 刷新后的页面里，同一个分块和另一个分块仍缺失
    for (const error of [missing('pricing-1'), missing('start-1')]) {
      await settled()
      expect(tab.preloadError(error)).toBe(false)
      expect(tab.routerWouldReload(error)).toBe(false)
    }
    await settled()
    expect(tab.location.reload).toHaveBeenCalledOnce()
  })

  it('隔了一个时间窗（下一次发布）可以再刷一次', async () => {
    const tab = page()
    const start = 1_000_000
    const now = vi.spyOn(Date, 'now').mockReturnValue(start)
    expect(tab.preloadError(missing('a'))).toBe(true)
    await settled()
    now.mockReturnValue(start + RELOAD_WINDOW_MS - 1)
    expect(tab.preloadError(missing('b'))).toBe(false)
    await settled()
    now.mockReturnValue(start + RELOAD_WINDOW_MS)
    expect(tab.preloadError(missing('c'))).toBe(true)
    await settled()
    expect(tab.location.reload).toHaveBeenCalledTimes(2)
  })

  it('刷新前先重取缺失的分块；分块样式表取不到时同样处理', async () => {
    const tab = page()
    expect(tab.preloadError(new Error('Unable to preload CSS for /assets/admin-1.css'))).toBe(true)
    expect(tab.location.reload).not.toHaveBeenCalled()
    await settled()
    expect(tab.fetched).toEqual(['https://app.test/assets/admin-1.css'])
    await settled()
    expect(tab.location.reload).toHaveBeenCalledOnce()
  })

  it('重取期间开始了写请求：不刷新，也不占额度', async () => {
    const tab = page()
    expect(tab.preloadError(missing('billing-1'))).toBe(true)
    const release = holdReload()
    await settled()
    expect(tab.location.reload).not.toHaveBeenCalled()
    release()
    expect(tab.preloadError(missing('billing-1'))).toBe(true)
    await settled()
    expect(tab.location.reload).toHaveBeenCalledOnce()
  })

  it('模块执行时抛的普通错误不刷新，也不占额度', async () => {
    const tab = page()
    expect(tab.preloadError(new Error('boom in module body'))).toBe(false)
    await settled()
    expect(tab.location.reload).not.toHaveBeenCalled()
    expect(tab.store.has(RELOAD_KEY)).toBe(false)
  })

  it('浏览器报告离线时保留当前页面，不占额度，路由也不自刷', async () => {
    const tab = page({ onLine: false })
    const error = missing('pricing-1')
    expect(tab.preloadError(error)).toBe(false)
    await settled()
    expect(tab.location.reload).not.toHaveBeenCalled()
    expect(tab.store.has(RELOAD_KEY)).toBe(false)
    expect(tab.routerWouldReload(error)).toBe(false)
  })

  it('当前页面填了表单：不刷新（注册时填好的姓名不会被清空）；换到别的页面后恢复', async () => {
    const tab = page({ pathname: '/register' })
    tab.typeInForm()
    const error = missing('register-1')
    expect(tab.preloadError(error)).toBe(false)
    await settled()
    expect(tab.location.reload).not.toHaveBeenCalled()
    expect(tab.routerWouldReload(error)).toBe(false)
    tab.location.pathname = '/pricing'
    expect(tab.preloadError(missing('pricing-1'))).toBe(true)
  })

  it('结账、退款等写操作进行中：不刷新，写请求不会被刷新打断后重发；结束后恢复', async () => {
    const tab = page()
    const checkout = vi.fn()
    const release = holdReload()
    checkout()
    expect(tab.preloadError(missing('billing-1'))).toBe(false)
    await settled()
    expect(tab.location.reload).not.toHaveBeenCalled()
    release()
    release()
    expect(checkout).toHaveBeenCalledOnce()
    expect(tab.preloadError(missing('billing-2'))).toBe(true)
  })

  it('写请求挂起时离开页面：再遇分块 404 不刷新；请求结束（成功或失败）才恢复', async () => {
    const tab = page({ pathname: '/app/w/billing-return' })
    let finish!: (value: string) => void
    let fail!: (error: Error) => void
    const confirm = vi.fn(() => new Promise<string>((resolve) => (finish = resolve)))
    const pending = holdReloadDuring(confirm)
    // 用户点「返回账单」：组件卸载、换了页面，但请求还挂着
    tab.location.pathname = '/app/w/billing'
    expect(tab.preloadError(missing('billing-1'))).toBe(false)
    await settled()
    expect(tab.location.reload).not.toHaveBeenCalled()
    finish('ok')
    await expect(pending).resolves.toBe('ok')
    expect(confirm).toHaveBeenCalledOnce()
    // 失败的请求同样在结束时解除
    const refund = holdReloadDuring(() => new Promise((_, reject) => (fail = reject)))
    expect(tab.preloadError(missing('billing-2'))).toBe(false)
    fail(new Error('network'))
    await expect(refund).rejects.toThrow('network')
    expect(tab.preloadError(missing('billing-3'))).toBe(true)
    await settled()
    expect(tab.location.reload).toHaveBeenCalledOnce()
  })

  it('写完整页跳转后一直不刷新；从浏览器的后退缓存回来才恢复', async () => {
    const tab = page()
    const events = new EventTarget()
    const location = { assign: vi.fn(), replace: vi.fn() }
    vi.stubGlobal('window', {
      location,
      addEventListener: events.addEventListener.bind(events),
    })
    const shown = (persisted: boolean) =>
      events.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }))
    await holdReloadDuring(async () => leaveTo('https://pay.example/1'))
    expect(location.assign).toHaveBeenCalledWith('https://pay.example/1')
    // 首次显示页面的 pageshow 不解除
    shown(false)
    expect(tab.preloadError(missing('billing-1'))).toBe(false)
    shown(true)
    shown(true)
    expect(reloadHeld()).toBe(false)
    expect(tab.preloadError(missing('billing-1'))).toBe(true)
    leaveTo('/app/w/billing', 'replace')
    expect(location.replace).toHaveBeenCalledWith('/app/w/billing')
    shown(true)
  })

  it.each(['get', 'set'] as const)(
    '会话存储%s失败：不刷新、不另抛存储异常，原错误交回原有处理且路由不再识别成缺块',
    async (fail) => {
      const tab = page({ fail })
      const error = missing('pricing-1')
      expect(() => tab.preloadError(error)).not.toThrow()
      await settled()
      expect(tab.location.reload).not.toHaveBeenCalled()
      expect(tab.routerWouldReload(error)).toBe(false)
      expect(error.message).toContain('pricing-1')
    },
  )
})
