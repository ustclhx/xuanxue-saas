import { defineConfig } from '@playwright/test'
import { logTo, serverLogPath } from './e2e/server-log.ts'
import base from './playwright.config.ts'

if (process.env.STAGING_URL || process.env.E2E_REAL_TURNSTILE === '1' || process.env.CLOUDFLARE_ENV)
  throw new Error('Smoke e2e only supports the isolated local server and Turnstile stub')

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
    'split-site-accounts.spec.ts',
    'i18n-preference.spec.ts',
  ],
  testIgnore: '**/staging/**',
  globalSetup: './e2e/smoke-setup.ts',
  // 停用冒烟套餐，免得它留在本地 worktree 库里出现在定价页（CI 的 xuanxue_ci_e2e 为一次性库）
  globalTeardown: './e2e/smoke-teardown.ts',
  timeout: 60_000,
  // 总时限含开发服务器启动（CI 最长约 2 分钟）；CI 实测全套约 5 分钟（2026-12-03，27 条），按 1.5 倍取 8 分钟，
  // 比 ci.yml 冒烟步骤的 10 分钟早停、留出写报告的时间（docs/ci.md「合并前冒烟」）
  globalTimeout: 480_000,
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
    },
    reuseExistingServer: false,
  },
})
