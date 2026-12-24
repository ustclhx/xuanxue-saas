import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cloudflare } from '@cloudflare/vite-plugin'
import { defineConfig, loadEnv } from 'vite'
import { syncLocalPaymentEnv } from '../../scripts/local-payment-env.mjs'
import templateConfig from '../../template.config.ts'
import { resolveAnnualMonths, resolveAnnualYearMark } from './scripts/annual-months.ts'
import { resolveBuildDate } from './scripts/build-date.ts'
import { marketingPerformanceOptions } from './scripts/client-template-config.ts'
import { addDevModuleRouting } from './scripts/dev-module-routing.ts'
import { ogImages } from './scripts/og-images.ts'
import { prerenderEnvFallback } from './scripts/prerender-env.ts'
import { pricingSnapshotPlugin } from './scripts/pricing-snapshot.ts'
import { sitePlugins } from './scripts/vite-shared.ts'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const performanceOptionsFile = fileURLToPath(
  new URL('./dist/.build/marketing-performance.json', import.meta.url),
)
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string
}
const appVersion = (() => {
  if (process.env.APP_VERSION) return process.env.APP_VERSION
  try {
    return (
      execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() || pkg.version
    )
  } catch {
    // 源码归档或无 git 的构建环境仍可构建，包版本作为最后回退。
    return pkg.version
  }
})()

// 部署流水线先运行 `pnpm deploy:resources` 写出已填好资源 ID 的 wrangler.deploy.json，
// 再经此变量让 Cloudflare 插件读取它（add-deploy-autoprovision 决策 4）；相对路径按 apps/web 解析。
// 未设置时沿用插件默认查找的 wrangler.jsonc，本地开发与 CI 构建不变。
const deployConfigPath = process.env.WRANGLER_DEPLOY_CONFIG
  ? resolve(fileURLToPath(new URL('./', import.meta.url)), process.env.WRANGLER_DEPLOY_CONFIG)
  : undefined

// Orca worktree 的端口写在仓库根目录的 .env.worktree（docs/09-parallel-plan.md §2）；
// 文件不存在时（主 checkout）使用默认端口。
const worktreeEnv = loadEnv('worktree', repoRoot, '')
const port = Number(worktreeEnv.WEB_PORT ?? 3000)
const inspectorPort = Number(worktreeEnv.WEB_INSPECTOR_PORT ?? 9229)

// Hyperdrive 本地连接：wrangler 优先读取这两个环境变量，其次是 wrangler.jsonc 中的 localConnectionString。
for (const binding of ['HYPERDRIVE', 'HYPERDRIVE_CACHED']) {
  const name = `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`
  const value = worktreeEnv[name]
  if (value && !process.env[name]) process.env[name] = value
}

// 构建日期：页面（__BUILD_DATE__）与分享图（ogImages）共用同一个值，来源见 scripts/build-date.ts
const buildDate = resolveBuildDate()

export default defineConfig(({ command, isPreview }) => {
  // 本地 dev 时把根目录 .env.local 的五项测试支付配置同步到 .dev.vars 管理区块（#26）
  if (command === 'serve') syncLocalPaymentEnv(new URL('./', import.meta.url))
  const adminMcpLimit = templateConfig.plugins['admin-mcp']?.rateLimitPerMinute
  return {
    build: {
      sourcemap: 'hidden',
      // 关闭模块预加载：首屏 HTML 原本带 60+ 个路由 chunk 的 modulepreload（含后台、账单等首屏不用的代码），
      // 与阻塞首绘的样式表抢带宽，导致 FCP / LCP 被推迟（docs/runbooks/launch-v1.md 2.3 trace）。
      modulePreload: false,
    },
    server: {
      port,
      strictPort: true,
      allowedHosts: Object.values(templateConfig.sites).flatMap((site) => site.hosts),
    },
    preview: {
      port,
      strictPort: true,
      allowedHosts: Object.values(templateConfig.sites).flatMap((site) => site.hosts),
    },
    define: {
      __APP_VERSION__: JSON.stringify(appVersion),
      // 首页季节位与「新」「2027」小标按构建日期取舍（content-growth-v2-tools 决策 5）：服务端与客户端用同一个值，
      // 预渲染页面水合时不会因访客当天的日期不同而不一致
      __BUILD_DATE__: JSON.stringify(buildDate),
      // 首页年度色带的十二个月（annual-report-2027 决策 5）：构建时用排盘引擎算好，首页不下载历法库
      __ANNUAL_MONTHS__: JSON.stringify(resolveAnnualMonths(buildDate)),
      // 年干支字形（季节位与色带的大字）
      __ANNUAL_YEAR_MARK__: JSON.stringify(resolveAnnualYearMark(buildDate)),
    },
    plugins: [
      ogImages({ buildDate }),
      // SSR 由 workerd 执行：Cloudflare 插件接管 Vite 的 ssr 环境
      cloudflare({
        viteEnvironment: { name: 'ssr' },
        ...(deployConfigPath ? { configPath: deployConfigPath } : {}),
        // Workers AI 无本地模拟；开发与预览禁用远程绑定，避免启动时要求登录或真实推理。
        remoteBindings: false,
        inspectorPort,
        // 分享卡渲染 Worker（apps/share-renderer）只在本地开发与 e2e 的开发服务器里作为辅助 Worker 同进程运行，
        // web 经同名服务绑定 SHARE_RENDERER 调用；生产构建不打包它（由发布流水线单独构建部署，docs/share-cards.md）。
        // 辅助 Worker 不支持静态资源，开发时改从本开发服务器读取同一批字体（public/fonts/share-card/）。
        auxiliaryWorkers: [
          {
            configPath: '../share-renderer/wrangler.jsonc',
            devOnly: true,
            config: { vars: { SHARE_CARD_FONT_ORIGIN: `http://localhost:${port}` } },
          },
        ],
        config: (config) => {
          // 本地开发时 Better Auth 的 baseURL 跟随实际端口（worktree 各不相同）；构建产物沿用 wrangler.jsonc
          if (command === 'serve' || process.env.APP_URL) {
            config.vars.APP_URL = process.env.APP_URL ?? `http://localhost:${port}`
            // 离线 e2e：占位 Gateway 让夹具模型通过「Provider 已配置」判定（详批与问 AI 入口），
            // 真实模型请求仍由各用例拦截；只在本地 dev 且显式设置时生效
            if (command === 'serve' && process.env.E2E_AI_GATEWAY_PLACEHOLDER === '1') {
              config.vars.AI_GATEWAY_ACCOUNT_ID = 'e2e-placeholder'
              config.vars.AI_GATEWAY_ID = 'e2e-placeholder'
            }
            // 组件预览页开关可由环境变量覆盖（smoke e2e 设为 false，断言未开启时 /dev/ui 返回 404）
            if (process.env.UI_PREVIEW !== undefined)
              config.vars.UI_PREVIEW = process.env.UI_PREVIEW
          }
          // pvuv e2e（playwright.pvuv.config.ts）在本地开发服务器上启用 pvuv。只在 serve 时覆盖：
          // 生产构建（即使设置了 APP_URL）不读环境里残留的 PVUV_SITE(S)、PLAUSIBLE_*，构建产物的 vars 只来自 wrangler.jsonc
          // 水合 e2e（e2e/hydration.spec.ts，随冒烟运行）同样在 serve 时按生产的 Plausible 多站映射输出头部配置
          if (command === 'serve')
            for (const name of [
              'PVUV_SITE',
              'PVUV_SITES',
              'PLAUSIBLE_DOMAIN',
              'PLAUSIBLE_HOST',
              'PLAUSIBLE_SITES',
            ] as const)
              if (process.env[name] !== undefined) config.vars[name] = process.env[name]
          // 本地 dev：content/ 与 .content-collections/ 的模块由 Vite 提供，不进 Worker；发布配置不加（Nightly #448）
          addDevModuleRouting(config, { command, isPreview })
          // 原地更新生效环境的绑定，避免 Vite 插件合并数组时追加重复绑定。
          const adminMcpBinding = config.ratelimits.find(({ name }) => name === 'RL_ADMIN_MCP')
          if (adminMcpBinding && typeof adminMcpLimit === 'number')
            adminMcpBinding.simple.limit = adminMcpLimit
        },
      }),
      // 预渲染用的 preview 以 Cloudflare 插件选中的变量为准，缺失或为空的键用 .dev.vars.example 的假值补齐（CI 无本地变量时全部补齐），不改工作区文件
      prerenderEnvFallback(),
      pricingSnapshotPlugin(
        process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_CACHED,
        templateConfig.billing.providers,
      ),
      marketingPerformanceOptions(performanceOptionsFile, {
        ...templateConfig.marketing.performance,
        prerender: templateConfig.marketing.enabled,
      }),
      ...sitePlugins(),
    ],
  }
})
