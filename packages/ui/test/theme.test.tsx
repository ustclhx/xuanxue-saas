import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { THEME_STORAGE_KEY, ThemeToggle, themeInitScript } from '../src/index.ts'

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
    runInitScript()
    expect(document.documentElement.classList.contains('dark')).toBe(false)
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
    expect(html).toContain('in-data-[theme-pref=dark]:before:bg-tint')
  })
})
