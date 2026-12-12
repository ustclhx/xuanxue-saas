import type { Viewer } from './viewer-store.ts'

type WorkspacePageViewer = {
  user: { id?: string | undefined; name: string }
  workspace: Viewer['spaces'][number]
  multiTenant: boolean
  spaces: Viewer['spaces']
}

/**
 * 应用区布局已在服务端读到登录用户与空间（getWorkspacePage），直接得出页头账户菜单的访客信息，
 * 与 getViewerSpaces 的结果一致：多租户关闭时只有个人空间，个人空间排在最前。
 */
export function pageViewer(page: WorkspacePageViewer): Viewer {
  const spaces = (page.multiTenant ? page.spaces : [page.workspace])
    .filter((space) => page.multiTenant || space.isPersonal)
    .map(({ id, name, slug, isPersonal }) => ({ id, name, slug, isPersonal }))
    .sort((a, b) => Number(b.isPersonal) - Number(a.isPersonal))
  return {
    signedIn: true,
    ...(page.user.id ? { userId: page.user.id } : {}),
    name: page.user.name,
    spaces,
  }
}
