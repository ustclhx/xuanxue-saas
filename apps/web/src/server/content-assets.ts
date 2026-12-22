// 内容正文读取用的 ASSETS 绑定（web-worker-slim 决策 1）。单独成文件：Worker 入口（server.ts）每个请求登记绑定时
// 不把内容索引（server/content-store.ts）带进入口模块的启动求值。

/** ASSETS 绑定只用到 fetch（结构化类型，Node 侧类型检查不需要 Workers 类型） */
export type ContentAssets = { fetch(request: Request): Promise<Response> }

let assets: ContentAssets | undefined

/** Worker 入口登记 ASSETS 绑定；同一隔离区内绑定不变，重复登记无副作用 */
export function bindContentAssets(binding: ContentAssets | undefined) {
  assets = binding
}

export function contentAssets(): ContentAssets | undefined {
  return assets
}
