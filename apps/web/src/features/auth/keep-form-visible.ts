import { type RefObject, useEffect } from 'react'

/** 键盘弹出动画的时长上限：只在聚焦后这段时间内跟随可视高度变化，之后访客自己滚动不受影响 */
const KEYBOARD_MS = 1000
const GAP = 12

/**
 * 手机键盘弹出后，让正在填写的输入框、人机验证与提交按钮一起留在可视区域（登录、注册、验证码、找回密码等认证页共用）。
 * 表单太高放不下时以输入框为准，提交按钮尽量往上靠。可视高度取 visualViewport：
 * iOS 与多数安卓浏览器的键盘只盖住页面，不改变页面高度，所以同时在页面末尾补出被键盘盖住的高度，才有余地滚上来。
 */
export function useKeepFormVisible(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const page = root.current
    const viewport = window.visualViewport
    if (!page || !viewport) return
    let focusedAt = 0
    const align = () => {
      const input = document.activeElement
      if (!(input instanceof HTMLInputElement) || !page.contains(input)) return
      const submit = input.form?.querySelector('button[type="submit"]')
      if (!submit) return
      // 放大查看时可视高度变小不是键盘
      const covered = viewport.scale > 1 ? 0 : window.innerHeight - viewport.height
      page.style.marginBottom = covered > 100 ? `${Math.round(covered)}px` : ''
      const top = viewport.offsetTop + GAP
      const bottom = viewport.offsetTop + viewport.height - GAP
      const field = (input.labels?.[0] ?? input).getBoundingClientRect().top
      const delta = Math.min(submit.getBoundingClientRect().bottom - bottom, field - top)
      if (delta > 0) window.scrollBy(0, delta)
    }
    const onFocus = () => {
      focusedAt = performance.now()
      align()
    }
    const onResize = () => {
      if (performance.now() - focusedAt < KEYBOARD_MS) align()
      else if (window.innerHeight - viewport.height <= 100) page.style.marginBottom = ''
    }
    page.addEventListener('focusin', onFocus)
    viewport.addEventListener('resize', onResize)
    return () => {
      page.removeEventListener('focusin', onFocus)
      viewport.removeEventListener('resize', onResize)
    }
  }, [root])
}
