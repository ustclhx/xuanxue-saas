import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { isScanned, LOADER, loaderNamespaces, pvuvSlotProblems, run } from './check-pvuv-slot.mjs'

test('可渲染源码与内容中的 data-pvuv-slot 被拦住，报错写明原因与改法', () => {
  const problems = pvuvSlotProblems([
    { path: 'apps/web/src/components/ad.tsx', text: '<div data-pvuv-slot="top" />' },
    { path: 'apps/web/content/blog/a.mdx', text: '<div DATA-PVUV-SLOT></div>' },
    { path: 'plugins/studio/x.ts', text: "el.dataset.pvuvSlot = 'a'" },
    { path: 'plugins/studio/y.ts', text: "el.dataset .pvuvSlot = 'a'" },
    { path: 'plugins/studio/z.ts', text: "el.dataset[ 'pvuvSlot' ] = 'a'" },
    { path: 'packages/ui/src/ok.tsx', text: '<div data-slot="card" data-ad-slot="x" />' },
  ])
  assert.equal(problems.length, 5)
  assert.match(problems[0], /fs\.js/)
  assert.match(problems[0], /改法/)
})

test('命名空间只认 setAttribute 字面量写法，其他写法直接报错', () => {
  const { namespaces } = loaderNamespaces("script.setAttribute('data-ns', 'xx1')")
  assert.deepEqual(namespaces, ['pvuv', 'xx1'])
  assert.equal(
    pvuvSlotProblems([{ path: 'apps/web/src/a.tsx', text: '<i data-xx1-slot />' }], namespaces)
      .length,
    1,
  )
  for (const text of [
    "script.setAttribute('data-ns', ns)",
    "script.setAttribute('DATA-NS', 'xx1')",
    "script.dataset.ns = 'xx1'",
    "script.dataset['ns'] = 'xx1'",
    "Object.assign(script, { 'data-ns': 'xx1' })",
  ])
    assert.match(loaderNamespaces(text).problems.join(), /命名空间/, text)
  assert.deepEqual(loaderNamespaces('script.defer = true'), { namespaces: ['pvuv'], problems: [] })
})

test('扫描范围：含 content-collections.ts，不扫测试、夹具与 public 下的非 html', () => {
  assert.equal(isScanned('apps/web/src/routes/index.tsx'), true)
  assert.equal(isScanned('apps/web/content/blog/en/a.mdx'), true)
  assert.equal(isScanned('apps/web/content-collections.ts'), true)
  assert.equal(isScanned('apps/web/public/verify.html'), true)
  assert.equal(isScanned('apps/web/public/app.js'), false)
  assert.equal(isScanned('apps/web/src/features/a.test.ts'), false)
  assert.equal(isScanned('apps/web/e2e/pvuv.spec.ts'), false)
  assert.equal(isScanned('plugins/media/fixtures/a.json'), false)
  assert.equal(isScanned('scripts/check-pvuv-slot.mjs'), false)
})

test('实际枚举：中文路径的已提交文件也被扫描，含标记时检查失败', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'pvuv-slot-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const write = (path, text) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  write(LOADER, 'script.defer = true')
  write('apps/web/src/routes/每日运势.tsx', 'export const A = () => <div data-pvuv-slot="a" />')
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
  git('init', '-q')
  git('add', '-A')
  const errors = []
  assert.equal(run({ cwd: repo, log: () => {}, error: (m) => errors.push(m) }), 1)
  assert.match(errors.join(), /每日运势\.tsx/)
})
