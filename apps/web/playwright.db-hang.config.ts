import { fileURLToPath } from 'node:url'
import { defineConfig } from '@playwright/test'
import { loadEnv } from 'vite'
import { logTo, serverLogPath } from './e2e/server-log.ts'
import base from './playwright.config.ts'

// 数据库挂起时公开页不被拖住（public-site-availability）：业务库与公开查询库都指向只接受连接、从不握手的本机端口，
// 从整页 HTTP 入口请求首页与 /pricing（匿名与带会话 Cookie 两种）。不需要真实数据库，也不跑价格夹具。
if (process.env.STAGING_URL || process.env.PRODUCTION_URL)
  throw new Error('db-hang e2e only supports the local dev server')

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const webPort = Number(loadEnv('worktree', repoRoot, '').WEB_PORT ?? 3000)
const hangPort = Number(process.env.DB_HANG_PORT ?? webPort + 1000)
const hanging = `postgres://app:app@127.0.0.1:${hangPort}/xuanxue_db_hang`
const server = Array.isArray(base.webServer) ? base.webServer[0] : base.webServer

export default defineConfig({
  ...base,
  testIgnore: [],
  testMatch: /\/e2e\/db-hang\/.*\.spec\.ts$/,
  globalSetup: undefined,
  webServer: [
    {
      command: 'node e2e/db-hang/hang-server.mjs',
      port: hangPort,
      reuseExistingServer: false,
      env: { DB_HANG_PORT: String(hangPort) },
    },
    {
      ...server,
      command: logTo('pnpm exec vite dev --config e2e/local.vite.ts', serverLogPath()),
      // 健康检查要查库，数据库挂起时不会就绪；改等不查库的 robots.txt
      url: `http://localhost:${webPort}/robots.txt`,
      reuseExistingServer: false,
      env: {
        ...server?.env,
        CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: hanging,
        CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_CACHED: hanging,
      },
    },
  ],
})
