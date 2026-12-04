import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { THEME_STORAGE_KEY } from '../src/index.ts'
import { ThemeToggle, themeInitScript } from '../src/project/index.ts'

const labels = { group: 'Theme', light: 'Light', dark: 'Dark', system: 'System' }

// happy-dom 的 matchMedia 不跟随系统设置：按测试需要模拟系统是否为深色
function mockSystemDark(dark: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: dark,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  )
}

function runInitScript() {
  new Function(themeInitScript())()
}

/** 模拟新打开一页：首帧脚本已有本页偏好时会直接返回（路由水合时的重复执行），新页面没有这些属性 */
function newPage() {
  document.documentElement.removeAttribute('data-theme-pref')
  document.documentElement.removeAttribute('data-theme-ready')
}

beforeEach(() => {
  localStorage.clear()
  document.documentElement.className = ''
  document.documentElement.removeAttribute('data-theme-pref')
  document.documentElement.removeAttribute('data-theme-ready')
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('首屏前内联脚本', () => {
  it('未设置偏好时跟随系统', () => {
    mockSystemDark(true)
    runInitScript()
    expect(document.documentElement.classList.contains('dark')).toBe(true)

    document.documentElement.className = ''
    newPage()
    mockSystemDark(false)
    runInitScript()
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })

  it('已保存的偏好优先于系统设置', () => {
    mockSystemDark(false)
    localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    runInitScript()
    expect(document.documentElement.classList.contains('dark')).toBe(true)

    mockSystemDark(true)
    localStorage.setItem(THEME_STORAGE_KEY, 'light')
    newPage()
    runInitScript()
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })
})

describe('水合时补上其他标签页的改动', () => {
  it('本页就绪前另一标签页把偏好改成深色：接管后按存储显示深色并选中深色', () => {
    mockSystemDark(false)
    runInitScript()
    const root = document.documentElement
    expect(root.getAttribute('data-theme-pref')).toBe('system')
    localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    render(<ThemeToggle labels={labels} />)
    expect(root.classList.contains('dark')).toBe(true)
    expect(root.getAttribute('data-theme-pref')).toBe('dark')
    expect(screen.getByRole('button', { name: 'Dark' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('存储不可用时沿用本页已选的偏好', () => {
    mockSystemDark(false)
    runInitScript()
    const root = document.documentElement
    root.setAttribute('data-theme-pref', 'dark')
    root.classList.add('dark')
    const denied = () => {
      throw new Error('denied')
    }
    vi.stubGlobal('localStorage', { getItem: denied, setItem: denied, removeItem: denied })
    render(<ThemeToggle labels={labels} />)
    expect(root.classList.contains('dark')).toBe(true)
    expect(root.getAttribute('data-theme-pref')).toBe('dark')
  })
})

describe('水合时补上系统配色变化', () => {
  it('「跟随系统」时水合前系统从深色变浅色：主题切换挂载后按当前系统配色重设', () => {
    mockSystemDark(true)
    runInitScript()
    const root = document.documentElement
    expect(root.classList.contains('dark')).toBe(true)
    // 水合前系统改成浅色：首帧脚本不监听系统配色
    mockSystemDark(false)
    expect(root.classList.contains('dark')).toBe(true)
    render(<ThemeToggle labels={labels} />)
    expect(root.classList.contains('dark')).toBe(false)
    expect(root.getAttribute('data-theme-pref')).toBe('system')
  })
})

describe('首帧脚本的选中标记与水合前点击', () => {
  it('写入 data-theme-pref；水合前点主题按钮立即保存并换色，水合后不再处理', () => {
    mockSystemDark(false)
    localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    runInitScript()
    const root = document.documentElement
    expect(root.getAttribute('data-theme-pref')).toBe('dark')

    const button = document.createElement('button')
    button.setAttribute('data-theme-option', 'light')
    const label = document.createElement('span')
    button.append(label)
    document.body.append(button)
    label.click()
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')
    expect(root.classList.contains('dark')).toBe(false)
    expect(root.getAttribute('data-theme-pref')).toBe('light')

    root.setAttribute('data-theme-ready', '')
    button.setAttribute('data-theme-option', 'dark')
    button.click()
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')
    button.remove()
  })
})

describe('真实水合（保留服务端 DOM）', () => {
  it('存储被拒绝、水合时首帧脚本被重新执行，选择仍保留且没有水合告警', async () => {
    // 审查第 2 轮回归：路由水合时重新插入首帧脚本，旧脚本从存储读取失败后写回 system，覆盖已选深色；
    // 首帧脚本写入的 aria-pressed 让 React 报属性水合告警
    mockSystemDark(false)
    const denied = () => {
      throw new DOMException('denied', 'SecurityError')
    }
    vi.stubGlobal('localStorage', { getItem: denied, setItem: denied, removeItem: denied })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    runInitScript()
    const container = document.createElement('div')
    container.innerHTML = renderToString(<ThemeToggle labels={labels} />)
    document.body.append(container)
    await new Promise((resolve) => setTimeout(resolve, 0))
    const pressed = (value: string) =>
      container.querySelector(`[data-theme-option="${value}"]`)?.getAttribute('aria-pressed')
    // 按钮一出现就有选中语义（不等 DOMContentLoaded）
    expect(pressed('system')).toBe('true')
    ;(container.querySelector('[data-theme-option="dark"]') as HTMLElement).click()
    expect(pressed('dark')).toBe('true')
    // 路由水合时重新插入并执行首帧脚本：已有本页偏好，不按存储覆盖
    runInitScript()
    expect(document.documentElement.getAttribute('data-theme-pref')).toBe('dark')
    await act(async () => {
      hydrateRoot(container, <ThemeToggle labels={labels} />)
    })
    expect(pressed('dark')).toBe('true')
    expect(pressed('system')).toBe('false')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(errors).not.toHaveBeenCalled()
    container.remove()
  })
})

describe('ThemeToggle', () => {
  it('切换后更新 <html> 类名与 localStorage，选择跟随系统时清除偏好', async () => {
    mockSystemDark(false)
    render(<ThemeToggle labels={labels} />)
    expect(screen.getByRole('button', { name: 'System' }).getAttribute('aria-pressed')).toBe('true')

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Dark' })))
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(screen.getByRole('button', { name: 'Dark' }).getAttribute('aria-pressed')).toBe('true')

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Light' })))
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'System' })))
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull()
  })

  it('挂载时读取已保存的偏好', () => {
    mockSystemDark(false)
    localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    render(<ThemeToggle labels={labels} />)
    expect(screen.getByRole('button', { name: 'Dark' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('服务端渲染不标记选中项、按钮可点，选中标记交给 <html> 的 data-theme-pref', () => {
    // 回归：水合前一律显示「跟随系统」且按钮禁用（2026-12-03 手机验收发现）
    const html = renderToString(<ThemeToggle labels={labels} />)
    expect(html).not.toMatch(/aria-pressed/)
    expect(html).not.toMatch(/disabled=""/)
    // 没有任何一项用 secondary 变体（选中底色）：水合前的选中底色由 brand.css 按 data-theme-pref 显示
    expect(html).not.toMatch(/[\s"]before:bg-tint[\s"]/)
  })
})
