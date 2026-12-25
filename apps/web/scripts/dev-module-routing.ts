/**
 * 本地 dev 下由 Vite 提供、不交给 Worker 的根路径（Nightly #448），并进 check-static-routing.ts 的 devWorkerFirst。
 * 客户端按「相对 apps/web 的根路径」请求模块：src、토정비결解读 JSON（content/tojeong）、内容集合生成目录
 * （.content-collections，黄历等页）与 content-store.ts 引用的索引字段表（scripts）；/@* 与 node_modules 是 Vite 自己的模块。
 * 本站的项目闸门在开发时不查静态资源（server/project-gate.ts），这些请求进 Worker 会得到 404 页。
 * 生产构建把它们打进 /assets，这些前缀在线上由应用返回带安全头的 404。守卫：scripts/dev-module-routing.test.ts
 */
export const DEV_MODULE_DIRS = ['src', 'content', '.content-collections', 'scripts'] as const

export const DEV_MODULE_RULES: readonly string[] = [
  '!/@*',
  '!/node_modules/*',
  ...DEV_MODULE_DIRS.map((dir) => `!/${dir}/*`),
]
