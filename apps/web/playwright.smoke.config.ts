import { defineConfig } from '@playwright/test'
import { logTo, serverLogPath } from './e2e/server-log.ts'
import base from './playwright.config.ts'

if (process.env.STAGING_URL || process.env.E2E_REAL_TURNSTILE === '1' || process.env.CLOUDFLARE_ENV)
  throw new Error('Smoke e2e only supports the isolated local server and Turnstile stub')

// 首页年度色带只在季节窗口内出现（annual-entry-events.spec.ts 要点它）：固定构建日期，用例不随运行日期变化
process.env.BUILD_DATE = '2026-12-15'

export default defineConfig({
  ...base,
  // split-site-accounts 4.1：两站账户隔离的双 Host 流程同样只依赖本地服务与隔离库，随冒烟进入 CI；
  // 语言偏好用例（东方站应用区语言回退、页头语言菜单）也只依赖本地服务，一并进入。
  // 外部 unlock 链接不自动扣费的关键断言拆成轻量用例（不经注册），进合并前检查
  // 主题刷新保留与手机导航面板关闭（就绪前后各一遍）也只依赖本地服务，进合并前检查
  testMatch: [
    'smoke.spec.ts',
    'smoke-reading-unlock.spec.ts',
    'smoke-theme-nav.spec.ts',
    // 点解锁去登录 / 付款再回来最关键的四条：返回键重载、回来后解锁区进视口、键盘遮挡、换号不露出资料（事项 391）；
    // 其余由 playwright.unlock-return.config.ts 在夜间运行
    'unlock-return.spec.ts',
    'split-site-accounts.spec.ts',
    'i18n-preference.spec.ts',
    // 两站各语言首页与主工具页水合无报错：正式域名代理到本地，头部统计配置按生产值输出（hydration.spec.ts）
    'hydration.spec.ts',
    // 旧 HTML 跨年、跨月（浏览器时钟改到下一年元旦与 3 月 1 日）后水合与控制台无报错
    'hydration-clock.spec.ts',
    // 预渲染页带统计、广告、未知参数与分享参数打开时水合无报错（事项 277，page-search.ts）
    'hydration-query.spec.ts',
    // 年度报告入口点击与示例展开：需要本配置按生产值输出的 Plausible 与 pvuv 头部
    'annual-entry-events.spec.ts',
    // 普通页刷新后水合前后退到分享页，统计脚本不带令牌；另两种情形在夜间全量（share-page-beacon-nightly.spec.ts）
    'share-page-beacon.spec.ts',
    // 重置密码页水合前离开，令牌不作为来源进统计；其余情形在每周全量（token-referrer-nightly.spec.ts）
    'token-referrer.spec.ts',
    // 线上只读用例的统计出口：离页上报只记录、不发出（只用本机服务端，约 2 秒）
    'stats-outlet.spec.ts',
  ],
  testIgnore: '**/staging/**',
  globalSetup: './e2e/smoke-setup.ts',
  // 停用冒烟套餐，免得它留在本地 worktree 库里出现在定价页（CI 的 xuanxue_ci_e2e 为一次性库）
  globalTeardown: './e2e/smoke-teardown.ts',
  timeout: 60_000,
  // 总时限含开发服务器启动（CI 最长约 2 分钟）；CI 实测全套 5.6–8 分钟（2026-12-23，45 条，中位 6.7），按中位 1.5 倍取 10 分钟，
  // 比 ci.yml 冒烟步骤的 12 分钟早停、留出写报告的时间（docs/ci.md「合并前冒烟」）
  globalTimeout: 600_000,
  reporter: [['list'], ['html', { open: 'never' }]],
  // trace 默认关；smoke-theme-nav.spec 失败时保留（只含公开页）
  use: { ...base.use, trace: 'off', video: 'off', screenshot: 'off', serviceWorkers: 'block' },
  webServer: {
    ...(Array.isArray(base.webServer) ? base.webServer[0] : base.webServer),
    command: logTo('pnpm exec vite dev --config e2e/smoke.vite.ts', serverLogPath('e2e-smoke')),
    env: {
      ...(Array.isArray(base.webServer) ? base.webServer[0]?.env : base.webServer?.env),
      WRANGLER_SEND_METRICS: 'false',
      // 与 production 一致：不开启组件预览页，smoke.spec 断言 /dev/ui 返回 404
      UI_PREVIEW: 'false',
      // 与 production 一致的统计多站映射（wrangler.jsonc env.production）：只在正式域名输出头部配置，
      // localhost 未登记、不加载统计；hydration.spec.ts 经正式域名代理时与生产的头部脚本顺序相同
      PLAUSIBLE_HOST: 'https://stats.ganjiday.com',
      PLAUSIBLE_SITES: 'ganjiday.com=ganjiday.com,arcanumber.com=arcanumber.com',
      PVUV_SITES: 'arcanumber.com=9WXDSwET,ganjiday.com=jphDLWjj',
    },
    reuseExistingServer: false,
  },
})
