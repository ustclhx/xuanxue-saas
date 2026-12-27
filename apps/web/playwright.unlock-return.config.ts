import { defineConfig, devices } from '@playwright/test'
import { logTo, serverLogPath } from './e2e/server-log.ts'
import smoke from './playwright.smoke.config.ts'

// 「点解锁 → 登录 / 付款 → 回来」的完整用例（事项 391）：与合并前冒烟用同一套准备（详批模型、积分包、付款替身），
// 冒烟只跑最关键的四条（unlock-return.spec.ts），这里跑其余的，由夜间检查运行（nightly.yml 的 unlock-return 套件）；
// 排盘表单按账号记住资料的用例（chart-form-memory.spec.ts）、工具页退出后按返回键的用例（tool-return-check.spec.ts）同样要真实的浏览器缓存，也放在这一套。
const server = Array.isArray(smoke.webServer) ? smoke.webServer[0] : smoke.webServer

export default defineConfig({
  ...smoke,
  // 冒烟配置按两个项目分文件，项目自己的 testMatch 优先：换成单个项目，否则跑的是冒烟用例
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  testMatch: /(unlock-return-(full|bfcache)|chart-form-memory|tool-return-check)\.spec\.ts$/,
  webServer: {
    ...server,
    command: logTo('pnpm exec vite dev --config e2e/smoke.vite.ts', serverLogPath('unlock-return')),
  },
})
