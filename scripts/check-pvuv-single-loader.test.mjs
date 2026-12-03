import assert from 'node:assert/strict'
import test from 'node:test'
import { isRuntimeSource, pvuvLoaderProblems } from './check-pvuv-single-loader.mjs'

const ok = [
  {
    path: 'packages/config/src/analytics.ts',
    text: "export const PVUV_SCRIPT_URL = 'https://www.pvuv.ai/f.js'",
  },
  { path: 'packages/config/src/index.ts', text: 'export { PVUV_SCRIPT_URL, PVUV_SCRIPT_ORIGIN }' },
  {
    path: 'apps/web/src/features/analytics/pvuv.ts',
    text: "import { PVUV_SCRIPT_URL } from '@xuanxue/config'\nexport const PVUV_SCRIPT_ID = 'xuanxue-pvuv-script'\nimport('./pvuv-loader.ts')",
  },
  { path: 'apps/web/src/features/analytics/pvuv-loader.ts', text: 'script.src = config.scriptUrl' },
  {
    path: 'apps/web/src/security-headers.ts',
    text: "import { PVUV_SCRIPT_ORIGIN } from '@xuanxue/config'",
  },
  // 注释里提到 pvuv.ai 不算地址字面量
  { path: 'apps/web/src/features/analytics/track.ts', text: '// 同步给 pvuv.ai（规则见 pvuv.ts）' },
]

test('只有 features/analytics 一个加载器时通过', () => {
  assert.deepEqual(pvuvLoaderProblems(ok), [])
})

test('第二个加载器的各种写法都被拦住，报错说明改法', () => {
  const bad = [
    { path: 'apps/web/src/features/site/pvuv.ts', text: '' },
    { path: 'apps/web/src/features/x/stats.ts', text: "s.src = 'https://www.pvuv.ai/f.js'" },
    { path: 'apps/web/src/features/x/head.ts', text: 'src: `//pvuv.ai/f.js`' },
    {
      path: 'apps/web/src/features/x/a.ts',
      text: "import { PVUV_SCRIPT_URL } from '@xuanxue/config'",
    },
    { path: 'apps/web/src/features/x/b.ts', text: "script.id = 'xuanxue-pvuv'" },
    { path: 'apps/web/src/features/x/c.ts', text: "import('../analytics/pvuv-loader.ts')" },
  ]
  const problems = pvuvLoaderProblems(bad)
  assert.equal(problems.length, bad.length)
  for (const [index, { path }] of bad.entries()) {
    assert.ok(problems[index]?.startsWith(`${path}:`))
    assert.match(problems[index] ?? '', /只能经 apps\/web\/src\/features\/analytics\/pvuv\.ts 加载/)
  }
})

test('只扫运行时源码，不含测试与生成文件', () => {
  assert.ok(isRuntimeSource('apps/web/src/features/site/pvuv.ts'))
  assert.ok(isRuntimeSource('plugins/media/src/x.tsx'))
  assert.ok(isRuntimeSource('plugins/media/routes/x.tsx'))
  assert.ok(!isRuntimeSource('apps/web/src/features/analytics/pvuv.test.ts'))
  assert.ok(!isRuntimeSource('apps/web/e2e/pvuv-privacy.ts'))
  assert.ok(!isRuntimeSource('apps/web/src/paraglide/messages.js'))
})
