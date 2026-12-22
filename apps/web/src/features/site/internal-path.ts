/**
 * 内部路径，对外一律 404：
 * - `/_site`：只给构建期预渲染请求使用的页面路由；
 * - `/_data`：服务端按需读取的内部静态资源（内容正文，web-worker-slim 决策 1），只经 ASSETS 绑定读取。
 * 判断前先规范化（internalPathOf）：逐层解码（单层、双层编码一致）、不分大小写、合并连续斜杠（含开头的 `//`），
 * 并去掉一段语言前缀（`/en/_data`、`/ZH-HANT/_data` 同样算内部路径）；结尾斜杠不影响。解码失败的地址按非法路径处理
 * （视为内部路径，返回 404 而不是 500）。
 * 项目闸门（server/project-gate.ts）据此不读静态资源，站点闸门（gate.ts siteGateDecision）据此在规范化跳转之前
 * 直接给本站 404，Worker 入口（server.ts）在环境校验失败时据此返回 404；其他源码不自己写正则。
 */
export function isInternalSitePath(pathname: string): boolean {
  const path = internalPathOf(pathname)
  return path === null || /^\/_(?:site|data)(?:\/|$)/.test(path)
}

/** 内部数据路径 `/_data`（isInternalSitePath 的一部分）：没有对应的页面路由，由应用渲染本站风格的 404 */
export function isInternalDataPath(pathname: string): boolean {
  const path = internalPathOf(pathname)
  return path !== null && /^\/_data(?:\/|$)/.test(path)
}

/** 形如语言代码的首段（`/en`、`/zh-hant`、`/ZH-HANS`）：内部前缀前面的一段语言前缀不改变判断 */
const LOCALE_SEGMENT = /^\/[a-z]{2}(?:-[a-z]{2,4})?(?=\/)/

/** 判断内部路径用的规范形式；解码失败返回 null */
function internalPathOf(pathname: string): string | null {
  let path = pathname
  // 逐层解码到不再变化（双层编码 `%255f` → `%5f` → `_`），层数有限
  for (let depth = 0; depth < 4; depth++) {
    let decoded: string
    try {
      decoded = decodeURIComponent(path)
    } catch {
      return null
    }
    if (decoded === path) break
    path = decoded
  }
  path = path.toLowerCase().replace(/\/{2,}/g, '/')
  return path.replace(LOCALE_SEGMENT, '')
}
