import { defineConfig } from 'vitest/config'

// 渲染核心与 Node 渲染器在 Node 中测试（与 Worker 共用同一份 satori）；Worker 入口只是把字体来源换成 ASSETS。
export default defineConfig({
  test: { include: ['test/**/*.test.ts'] },
})
