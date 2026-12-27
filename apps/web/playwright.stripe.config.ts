import { fileURLToPath } from 'node:url'
import { defineConfig, devices } from '@playwright/test'
import { loadEnv } from 'vite'
import { logTo, serverLogPath } from './e2e/server-log.ts'
import { liveTarget, stagingUrl } from './e2e-live/live-env.ts'

// 真实 Stripe 测试模式的端到端验收（openspec add-billing-and-credits tasks.md 10.1，staging 场景复用于 11.1）。
// 与离线 suite（playwright.config.ts）分开，两种目标：
// - 本地（默认）：只允许在 Orca worktree 的隔离库中运行；保留根目录 .env.local 中的测试支付凭据，
//   启动本 worktree 的 web，并由 globalSetup 启动 `stripe listen` 把测试回调转发到本地。
//   pnpm --filter @xuanxue/web exec playwright test -c playwright.stripe.config.ts
// - staging：设置 STAGING_URL（与只读核对用的 STAGING_READONLY_DATABASE_URL）；不起本地服务，
//   回调由 Stripe 直接投递到 staging 登记的 webhook 地址。
//   STAGING_URL=https://web-staging.xuanxue-jobs.workers.dev pnpm --filter @xuanxue/web exec playwright test -c playwright.stripe.config.ts
// 用测试卡下单并写库，不对生产运行；只设 PRODUCTION_URL 时会悄悄改跑本地，直接拒绝
if (process.env.PRODUCTION_URL)
  throw new Error(
    'Stripe e2e only supports the isolated local server or staging: unset PRODUCTION_URL, then retry (set STAGING_URL to run against staging)',
  )

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const worktreeEnv = loadEnv('worktree', repoRoot, '')
const webPort = Number(worktreeEnv.WEB_PORT ?? 3000)
const local = liveTarget === 'local'

export default defineConfig({
  testDir: './e2e-live',
  // 同目录的 *.test.ts 是 vitest 单元测试（替身 fetch）
  testMatch: '**/*.spec.ts',
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  // 托管结账页与真实回调都有网络往返
  timeout: 180_000,
  // 通知的 API 版本必须与代码锁定的一致：本地 stripe listen 就绪时核对版本（不一致即停下并指向预发路径）；
  // 预发开跑前只读核对测试模式端点的版本与事件
  globalSetup: local ? './e2e-live/stripe-listen.ts' : './e2e-live/stripe-staging-endpoint.ts',
  use: {
    baseURL: stagingUrl ?? `http://localhost:${webPort}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  ...(local && {
    webServer: [
      {
        command: logTo('pnpm dev', serverLogPath('stripe-live-auth')),
        url: `http://localhost:${webPort}/api/health`,
        reuseExistingServer: false,
        timeout: 120_000,
      },
    ],
  }),
})
