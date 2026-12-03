import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { Button } from '../components/button.tsx'
import { THEME_STORAGE_KEY, THEMES, type Theme } from '../components/theme.tsx'
import { cn } from '../lib/utils.ts'

// 项目定制（docs/design/forks.md「复制到 packages/ui/src/project/ 的模板组件」）：模板 components/theme.tsx 的
// 首帧脚本、useTheme 与 ThemeToggle 的副本，改为水合前就显示正确选中项、点击即生效；常量与类型沿用模板。
// 主题切换（next-themes 风格）：偏好存 localStorage，未设置时跟随系统；
// 给 <html> 切换 `dark` 类，颜色全部来自 globals.css 中的 CSS 变量。
// 首屏前由 themeInitScript 在 <head> 内同步设置类名，避免先浅后深的闪烁。

const DARK_QUERY = '(prefers-color-scheme: dark)'

/**
 * 首屏前执行的内联脚本：读取偏好并给 <html> 设置 `dark` 类与 `data-theme-pref`（切换按钮的选中标记据此显示）。
 * 放在 <head> 中、样式表之前，且不依赖任何打包产物；读取失败（如禁用存储）时按跟随系统处理。
 * 项目改动：同时在 document 上委托 `[data-theme-option]` 的点击，页面脚本就绪（水合）前点主题按钮也立即生效；
 * 主题按钮一插入页面就同步 aria-pressed（菜单可能在 DOM 就绪前就打开），每次点击后再同步；水合后由 useTheme
 * 处理，委托与同步只在 <html> 没有 `data-theme-ready` 时动作。`data-theme-pref` 是本页的偏好状态：存储不可用时
 * 选择仍保留在本页（useTheme 读它）。路由水合时会重新插入本脚本：已有本页偏好时直接返回，不按存储覆盖、
 * 不重复注册监听。
 */
export function themeInitScript(storageKey: string = THEME_STORAGE_KEY): string {
  const key = JSON.stringify(storageKey)
  return `(function(){var r=document.documentElement;if(r.hasAttribute('data-theme-pref'))return;function p(){if(r.hasAttribute('data-theme-ready'))return;var t=r.getAttribute('data-theme-pref');document.querySelectorAll('[data-theme-option]').forEach(function(b){var v=String(b.getAttribute('data-theme-option')===t);if(b.getAttribute('aria-pressed')!==v)b.setAttribute('aria-pressed',v)})}function a(t){t=t==='light'||t==='dark'?t:'system';r.classList.toggle('dark',t==='dark'||(t==='system'&&matchMedia(${JSON.stringify(DARK_QUERY)}).matches));r.setAttribute('data-theme-pref',t);p()}var t;try{t=localStorage.getItem(${key})}catch(e){}a(t);var o=new MutationObserver(function(){if(r.hasAttribute('data-theme-ready'))o.disconnect();else p()});o.observe(r,{childList:true,subtree:true});document.addEventListener('click',function(e){var b=e.target&&e.target.closest&&e.target.closest('[data-theme-option]');if(!b||r.hasAttribute('data-theme-ready'))return;var v=b.getAttribute('data-theme-option');try{v==='system'?localStorage.removeItem(${key}):localStorage.setItem(${key},v)}catch(e){}a(v)})})()`
}

function isTheme(value: unknown): value is Theme {
  return THEMES.includes(value as Theme)
}

function readStoredTheme(storageKey: string): Theme {
  try {
    const value = localStorage.getItem(storageKey)
    return isTheme(value) ? value : 'system'
  } catch {
    return 'system'
  }
}

/**
 * 本页当前偏好：以首帧脚本与 applyTheme 写在 <html> 上的 `data-theme-pref` 为准，存储被拒绝时
 * 首帧点击或本页的选择也不会在水合后丢失；没有该属性（未执行首帧脚本）时读存储。
 */
function readTheme(storageKey: string): Theme {
  const current = document.documentElement.getAttribute('data-theme-pref')
  return isTheme(current) ? current : readStoredTheme(storageKey)
}

function applyTheme(theme: Theme) {
  const dark = theme === 'dark' || (theme === 'system' && matchMedia(DARK_QUERY).matches)
  document.documentElement.classList.toggle('dark', dark)
  document.documentElement.setAttribute('data-theme-pref', theme)
}

// 同一页面内的订阅者（storage 事件只在其他标签页触发）
const listeners = new Set<() => void>()

function subscribe(storageKey: string, onChange: () => void) {
  const sync = () => {
    applyTheme(readTheme(storageKey))
    onChange()
  }
  // 其他标签页改了偏好：以存储为准更新本页
  const onStorage = (event: StorageEvent) => {
    if (event.key !== storageKey) return
    applyTheme(readStoredTheme(storageKey))
    onChange()
  }
  const media = matchMedia(DARK_QUERY)
  listeners.add(onChange)
  window.addEventListener('storage', onStorage)
  media.addEventListener('change', sync)
  return () => {
    listeners.delete(onChange)
    window.removeEventListener('storage', onStorage)
    media.removeEventListener('change', sync)
  }
}

/** 当前主题偏好与切换函数；服务端渲染与水合时为 `system`，水合后读取实际偏好 */
function useTheme(storageKey: string = THEME_STORAGE_KEY) {
  const theme = useSyncExternalStore(
    useCallback((onChange) => subscribe(storageKey, onChange), [storageKey]),
    () => readTheme(storageKey),
    () => 'system' as const,
  )
  const setTheme = useCallback(
    (next: Theme) => {
      try {
        if (next === 'system') localStorage.removeItem(storageKey)
        else localStorage.setItem(storageKey, next)
      } catch {
        // 存储不可用时只在本次页面内生效
      }
      applyTheme(next)
      for (const listener of listeners) listener()
    },
    [storageKey],
  )
  return { theme, setTheme }
}

type ThemeToggleProps = {
  /** 各选项与整组的可读名称（由应用按语言传入） */
  labels: Record<Theme | 'group', string>
  storageKey?: string | undefined
  className?: string | undefined
}

const noopSubscribe = () => () => {}

/**
 * 水合前的选中标记：由首帧脚本写在 <html> 上的 `data-theme-pref` 决定（与 secondary 变体同样的底色），
 * 不显示服务端快照的「跟随系统」。类名逐项写全，供 Tailwind 扫描。
 */
const EARLY_PRESSED: Record<Theme, string> = {
  light:
    'in-data-[theme-pref=light]:text-foreground in-data-[theme-pref=light]:before:bg-tint in-data-[theme-pref=light]:before:ring-1 in-data-[theme-pref=light]:before:ring-tint',
  dark: 'in-data-[theme-pref=dark]:text-foreground in-data-[theme-pref=dark]:before:bg-tint in-data-[theme-pref=dark]:before:ring-1 in-data-[theme-pref=dark]:before:ring-tint',
  system:
    'in-data-[theme-pref=system]:text-foreground in-data-[theme-pref=system]:before:bg-tint in-data-[theme-pref=system]:before:ring-1 in-data-[theme-pref=system]:before:ring-tint',
}

/**
 * 浅色 / 深色 / 跟随系统 三选一的切换按钮组。项目改动：水合前不禁用、选中标记由首帧脚本决定，
 * 点击由 themeInitScript 的委托处理；水合后标记 `data-theme-ready`，改由 React 状态处理。
 */
export function ThemeToggle({ labels, storageKey, className }: ThemeToggleProps) {
  const { theme, setTheme } = useTheme(storageKey)
  const hydrated = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  )
  useEffect(() => {
    document.documentElement.setAttribute('data-theme-ready', '')
  }, [])
  return (
    <fieldset
      aria-label={labels.group}
      data-slot="theme-toggle"
      // 模板改动：触屏上间距加到 8，sm 按钮扩大的点击区域不盖住相邻选项（§4 触控目标规则 2）
      className={cn(
        'inline-flex gap-1 rounded-md border bg-background p-1 pointer-coarse:gap-2',
        className,
      )}
    >
      {THEMES.map((value) => (
        <Button
          key={value}
          type="button"
          size="sm"
          variant={hydrated && theme === value ? 'secondary' : 'ghost'}
          className={hydrated ? undefined : EARLY_PRESSED[value]}
          aria-pressed={hydrated ? theme === value : undefined}
          // 首帧脚本在水合前写入 aria-pressed（服务端不输出）：只对这个有意改动的属性抑制水合告警
          suppressHydrationWarning
          data-theme-option={value}
          onClick={() => setTheme(value)}
        >
          {labels[value]}
        </Button>
      ))}
    </fieldset>
  )
}
