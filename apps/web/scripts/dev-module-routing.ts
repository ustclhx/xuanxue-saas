/**
 * 本地 dev 下由 Vite 提供、不交给 Worker 的根路径前缀（Nightly #448）。
 * 客户端按「相对 apps/web 的根路径」请求 src 以外的模块：토정비결解读 JSON（content/tojeong）与
 * 内容集合生成目录（.content-collections，黄历等页），以及 content-store.ts 引用的索引字段表（scripts）。wrangler.jsonc 的 run_worker_first 未排除时，
 * 这些请求进 Worker 得到 404 页。生产构建把它们打进 /assets，发布配置不加这几条，
 * 这些前缀在线上仍由应用返回带安全头的 404。守卫：scripts/dev-module-routing.test.ts
 */
export const DEV_MODULE_DIRS = ['content', '.content-collections', 'scripts'] as const

/**
 * 开发服务器里页面地址先到 Worker，不先经过 Vite 自己的中间件；public/ 下的静态目录由 Vite 提供。
 * 线上不能这样写（wrangler.jsonc 的说明：缺失文件的 404 会带一年缓存）。
 */
export const DEV_WORKER_FIRST = [
  '/*',
  '!/assets/*',
  '!/tarot/*.webp',
  '!/fonts/*',
  '!/images/*',
  '!/geo/*',
  '!/og/*',
] as const

interface AssetsConfig {
  assets?: { run_worker_first?: boolean | string[] | undefined } | undefined
}

/** 只在开发服务器（serve 且不是 preview）换成上面两组规则，并保留 wrangler.jsonc 里的排除项 */
export function addDevModuleRouting(
  config: AssetsConfig,
  env: { command: 'serve' | 'build'; isPreview?: boolean | undefined },
) {
  const rules = config.assets?.run_worker_first
  if (env.command !== 'serve' || env.isPreview || !config.assets || !Array.isArray(rules)) return
  config.assets.run_worker_first = [
    ...new Set([
      ...DEV_WORKER_FIRST,
      ...rules.filter((rule) => rule.startsWith('!')),
      ...DEV_MODULE_DIRS.map((dir) => `!/${dir}/*`),
    ]),
  ]
}
