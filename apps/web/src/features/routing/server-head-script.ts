import { createIsomorphicFn } from '@tanstack/react-start'
import { headerMenuDismissScript } from '../site/header-menu-script.ts'
import { assetRecoveryScript } from './asset-recovery.ts'

/**
 * 根布局 head 里只由服务端输出的脚本，合成一条：客户端给空字符串，脚本文字不进首页脚本包；
 * 客户端视角下只能有一条空脚本，多一条会被路由按内容合并、后面的脚本错位（root-head-scripts.test.ts）。
 */
export const serverOnlyHeadScript = () => `${assetRecoveryScript()};${headerMenuDismissScript()}`
export const serverOnlyHeadScriptTag = createIsomorphicFn()
  .server(() => serverOnlyHeadScript())
  .client(() => '')
