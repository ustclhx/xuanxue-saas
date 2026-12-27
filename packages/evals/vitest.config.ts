import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['src/**/*.test.ts'] } },
      // 各评测套件的离线单测（仓库根的 evals/）：现场复算排盘数据，慢机器上单条可到一分多钟
      {
        test: { name: 'suites', include: ['../../evals/*/*.test.ts'], testTimeout: 180_000 },
      },
    ],
  },
})
