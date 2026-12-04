import { defineConfig } from '@playwright/test'
import base from './playwright.config.ts'

// pvuv 的 e2e（replace-pvuv-with-template D5）：开发服务器启用 pvuv，拦截上报地址，不向真实服务上报。
// f.js 在测试时从 www.pvuv.ai 只读下载，结果随 pvuv 发版变化，所以不进合并检查，由夜间检查运行（nightly.yml 的 e2e 矩阵 pvuv 套件）。
// - pvuv.spec.ts（模板）：localhost 未登记，走兜底 PVUV_SITE；
// - pvuv-privacy.spec.ts（项目）：正式域名代理到本地，按 PVUV_SITES 解析两站各自的 site（与生产配置相同）。
if (process.env.STAGING_URL || process.env.PRODUCTION_URL)
  throw new Error('pvuv e2e only supports the local dev server')

const server = Array.isArray(base.webServer) ? base.webServer[0] : base.webServer

export default defineConfig({
  ...base,
  testIgnore: [],
  // 只匹配 e2e/ 顶层的两份：e2e/production/pvuv-privacy.spec.ts 是生产只读用例，不能在这里跑
  testMatch: /\/e2e\/pvuv(-privacy)?\.spec\.ts$/,
  webServer: {
    ...server,
    command: server?.command ?? 'pnpm dev',
    env: {
      ...server?.env,
      PVUV_SITE: 'site_e2e',
      PVUV_SITES: 'arcanumber.com=9WXDSwET,ganjiday.com=jphDLWjj',
    },
  },
})
