// @vitest-environment happy-dom
import { THEME_STORAGE_KEY } from '@xuanxue/ui'
import { themeInitScript } from '@xuanxue/ui/project'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SIGNED_IN_ATTR, SIGNED_IN_KEY, signedInHintScript } from '../i18n/home-locale.ts'
import { SITE_THEME_DEFAULT_MARK, siteThemeScript } from './theme.ts'

// 站点默认主题脚本（refresh-visual-system-warm D3）：与模板 themeInitScript 按 __root.tsx 中的顺序先后执行
function boot(site: 'east' | 'west', systemDark: boolean) {
  // 每次模拟新打开一页：项目首帧脚本在已有本页偏好时直接返回（路由水合时的重复执行）
  document.documentElement.removeAttribute('data-theme-pref')
  document.documentElement.removeAttribute('data-theme-ready')
  document.documentElement.setAttribute('data-site', site)
  document.documentElement.classList.remove('dark')
  window.matchMedia = ((query: string) => ({ matches: systemDark, media: query })) as never
  // biome-ignore lint/security/noGlobalEval: 测试中执行将写入 <head> 的内联脚本
  ;(0, eval)(siteThemeScript())
  // biome-ignore lint/security/noGlobalEval: 同上
  ;(0, eval)(themeInitScript())
  return document.documentElement.classList.contains('dark')
}

describe('siteThemeScript', () => {
  // Node 自带的 localStorage 在未提供存储文件时不可用，会遮住 happy-dom 的实现：用内存实现替换
  beforeEach(() => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    })
  })

  it('西方站首次到访：系统为深色也渲染浅色，并保存为浅色', () => {
    expect(boot('west', true)).toBe(false)
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')
    expect(localStorage.getItem(SITE_THEME_DEFAULT_MARK)).toBe('1')
  })

  it('西方站：已选择深色时不改动', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    expect(boot('west', false)).toBe(true)
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
  })

  it('西方站：写入过默认值后改选跟随系统（主题键被删除），不再写回浅色', () => {
    boot('west', true)
    localStorage.removeItem(THEME_STORAGE_KEY)
    expect(boot('west', true)).toBe(true)
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull()
  })

  it('东方站不写入默认值，未保存选择时跟随系统', () => {
    expect(boot('east', true)).toBe(true)
    expect(boot('east', false)).toBe(false)
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull()
    expect(localStorage.getItem(SITE_THEME_DEFAULT_MARK)).toBeNull()
  })
})

describe('signedInHintScript', () => {
  beforeEach(() => {
    document.documentElement.removeAttribute(SIGNED_IN_ATTR)
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    })
  })

  function runHint() {
    // biome-ignore lint/security/noGlobalEval: 测试中执行将写入 <head> 的内联脚本
    ;(0, eval)(signedInHintScript())
    return document.documentElement.hasAttribute(SIGNED_IN_ATTR)
  }

  it('有未过期的登录信号时首帧在 <html> 打上 data-signed-in 标记', () => {
    localStorage.setItem(SIGNED_IN_KEY, String(Date.now() + 60_000))
    expect(runHint()).toBe(true)
  })

  it('无信号、已过期或格式非法时不打标记', () => {
    expect(runHint()).toBe(false)
    localStorage.setItem(SIGNED_IN_KEY, String(Date.now() - 1000))
    expect(runHint()).toBe(false)
    localStorage.setItem(SIGNED_IN_KEY, 'yes')
    expect(runHint()).toBe(false)
  })
})
