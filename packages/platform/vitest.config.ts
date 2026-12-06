import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest({
            remoteBindings: false,
            wrangler: { configPath: './test/wrangler.jsonc' },
          }),
        ],
        test: { name: 'cloudflare', include: ['test/cloudflare.test.ts'] },
      },
      // 缓存连续失败告警的计数逻辑不依赖运行时，按普通 Node 单元测试运行
      { test: { name: 'unit', include: ['test/cache-monitor.test.ts'] } },
    ],
  },
})
