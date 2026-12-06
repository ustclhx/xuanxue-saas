import { useEffect, useState } from 'react'
import { getViewerSpaces } from './viewer.functions.ts'

/**
 * 当前访客（是否登录与可进入的空间）的页面级共享读取：页头账户菜单与工具页的档案入口共用同一次请求
 * （add-birth-profiles-daily-horoscope design D4「复用页头的 viewer 状态，不另发请求」）。
 * 只在浏览器水合后调用；请求失败按未登录处理，且允许之后重试。
 */
export type Viewer = Awaited<ReturnType<typeof getViewerSpaces>>

const SIGNED_OUT: Viewer = { signedIn: false, name: '', spaces: [] }
let pending: Promise<Viewer> | undefined
/** 本页已读到的登录状态（router.tsx 只在已登录时为进应用区的跳转写语言 Cookie） */
export let viewerSignedIn = false

export function loadViewer(): Promise<Viewer> {
  pending ??= getViewerSpaces().then(
    (viewer) => {
      viewerSignedIn = viewer.signedIn
      return viewer
    },
    () => {
      pending = undefined
      return SIGNED_OUT
    },
  )
  return pending
}

/** 测试与登录状态变化后清除缓存 */
export function resetViewer(): void {
  pending = undefined
  viewerSignedIn = false
}

/**
 * 水合前与读取中为 null。`seed`：页面已从服务端拿到当前访客（应用区布局的 loader）时先用它渲染，
 * 不经过「未登录」状态；水合后照常读取一次，已退出或会话失效时换成未登录。
 */
export function useViewer(seed?: Viewer): Viewer | null {
  const [viewer, setViewer] = useState<Viewer | null>(null)
  useEffect(() => {
    let active = true
    void loadViewer().then((value) => {
      if (active) setViewer(value)
    })
    return () => {
      active = false
    }
  }, [])
  return viewer?.signedIn === false ? viewer : (seed ?? viewer)
}
