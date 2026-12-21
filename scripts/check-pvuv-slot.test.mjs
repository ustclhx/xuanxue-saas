import assert from 'node:assert/strict'
import test from 'node:test'
import { isScanned, loaderNamespaces, pvuvSlotProblems } from './check-pvuv-slot.mjs'

test('可渲染源码与内容中的 data-pvuv-slot 被拦住，报错写明原因与改法', () => {
  const problems = pvuvSlotProblems([
    { path: 'apps/web/src/components/ad.tsx', text: '<div data-pvuv-slot="top" />' },
    { path: 'apps/web/content/blog/a.mdx', text: '<div DATA-PVUV-SLOT></div>' },
    { path: 'plugins/studio/x.ts', text: "el.dataset.pvuvSlot = 'a'" },
    { path: 'packages/ui/src/ok.tsx', text: '<div data-slot="card" data-ad-slot="x" />' },
  ])
  assert.equal(problems.length, 3)
  assert.match(problems[0], /fs\.js/)
  assert.match(problems[0], /改法/)
})

test('加载器写死 data-ns 时同时禁止 data-<ns>-slot；不是字面量时报错', () => {
  const { namespaces } = loaderNamespaces("script.setAttribute('data-ns', 'xx1')")
  assert.deepEqual(namespaces, ['pvuv', 'xx1'])
  assert.equal(
    pvuvSlotProblems([{ path: 'apps/web/src/a.tsx', text: '<i data-xx1-slot />' }], namespaces)
      .length,
    1,
  )
  assert.equal(loaderNamespaces("script.setAttribute('data-ns', ns)").problems.length, 1)
  assert.deepEqual(loaderNamespaces('script.defer = true').namespaces, ['pvuv'])
})

test('扫描范围：不扫测试、夹具与 public 下的非 html', () => {
  assert.equal(isScanned('apps/web/src/routes/index.tsx'), true)
  assert.equal(isScanned('apps/web/content/blog/en/a.mdx'), true)
  assert.equal(isScanned('apps/web/public/verify.html'), true)
  assert.equal(isScanned('apps/web/public/app.js'), false)
  assert.equal(isScanned('apps/web/src/features/a.test.ts'), false)
  assert.equal(isScanned('apps/web/e2e/pvuv.spec.ts'), false)
  assert.equal(isScanned('plugins/media/fixtures/a.json'), false)
  assert.equal(isScanned('scripts/check-pvuv-slot.mjs'), false)
})
