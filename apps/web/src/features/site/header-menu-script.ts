import { createIsomorphicFn } from '@tanstack/react-start'

/**
 * 页头 `<details>` 浮层的补充行为：点击外部与 Esc 关闭，Esc 后焦点回到按钮（展开与收起本身不依赖脚本）。
 * 以 <head> 内联脚本在整个文档上委托（__root.tsx），页面脚本就绪（水合）前同样生效：面板服务端即可展开，
 * 刚加载就打开时也要能关。只处理带 `data-dismiss` 的 `<details>`（第一个子元素是 `<summary>`）。Esc 只在焦点位于打开的菜单内
 * （或页面没有焦点）时处理，且跳过组件已处理（defaultPrevented）的按键：正文输入框、对话框、其他弹层的 Esc 不受影响；
 * 关闭全部打开的菜单后只把焦点还给一次——焦点所在的最外层菜单的按钮。
 * 路由水合时脚本会再执行一次，已注册则直接返回。按字节手写压缩。
 */
export function headerMenuDismissScript(): string {
  return `(function(d,q){if(d.__dm)return;d.__dm=1;function l(){return d.querySelectorAll(q)}d.addEventListener('pointerdown',function(e){l().forEach(function(x){x.contains(e.target)||(x.open=!1)})});d.addEventListener('keydown',function(e){var t=e.target,o=l(),f,i;if(e.key!='Escape'||e.defaultPrevented||!o.length)return;for(i=0;i<o.length;i++)if(o[i].contains(t)){f=o[i];break}if(!f&&t!=d.body&&t!=d.documentElement)return;for(i=o.length;i--;)o[i].open=!1;(f||o[0]).firstChild.focus()})})(document,'details[data-dismiss][open]')`
}

/**
 * 根布局 head 用的版本：脚本只由服务端输出到首屏 HTML。客户端给空字符串，脚本文字不进首页脚本包；
 * 路由在客户端接管 head 时按内容查找同名脚本，没找到会插入一个空脚本，不影响已在首屏注册的监听。
 */
export const headerMenuDismissHeadScript = createIsomorphicFn()
  .server(() => headerMenuDismissScript())
  .client(() => '')
