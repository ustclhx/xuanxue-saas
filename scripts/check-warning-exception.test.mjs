// 项目守卫：brandContrast 中「状态配色 warning / --surface-2」例外的成立条件（设计师 2026-12-03 决定不改品牌色）。
// 例外成立的前提是「未完成」徽标在 xuanxue 里实际落在页面底色 --background 上：应用区为顶部布局，
// 对话页（顶部布局分支）用 bg-background，且两站浅色下徽标对 --background 达标。
// 任一前提变化时本测试失败；徽标在真实页面上的底色与对比度另由 apps/web/e2e/chat-status-contrast.spec.ts 实测。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkBrandContrast } from './check-brand-contrast.mjs'

const ROOT = join(import.meta.dirname, '..')
const read = (path) => readFileSync(join(ROOT, path), 'utf8')
const CHECK = '状态配色 warning / --surface-2'
const FIX =
  '例外不再成立：把 apps/web/src/styles/brand.css 浅色 :root[data-site] 的 --warning 改为 #875700，' +
  '并在 :root.dark[data-site] 写回 #fcd34d（前后图见私有证据库 xuanxue-sync-0.13.0/warning-color/），' +
  '提交使用者确认后删除 scripts/check-ui.allow.local.json 中的这两条例外与本测试。'

const entries = (JSON.parse(read('scripts/check-ui.allow.local.json')).brandContrast ?? []).filter(
  (entry) => entry.check === CHECK,
)
const registered = entries.length > 0

test('warning 例外只登记在两站浅色，不用通配范围', { skip: !registered }, () => {
  assert.deepEqual(
    entries.map((entry) => entry.scope).sort(),
    ['site=east light', 'site=west light'],
    '这条例外只适用于两站浅色；其他范围出现同一失败说明前提变了。' + FIX,
  )
})

test('warning 例外的前提：应用区为顶部布局', { skip: !registered }, () => {
  assert.match(read('template.config.ts'), /appLayout:\s*'topbar'/, FIX)
})

test('warning 例外的前提：顶部布局下对话页底色是 --background', { skip: !registered }, () => {
  assert.match(
    read('apps/web/src/features/ai/chat-page.tsx'),
    /inShell \? 'bg-surface-2' : 'bg-background'/,
    FIX,
  )
})

test('warning 例外的前提：各站各模式下「未完成」徽标对 --background 达标', {
  skip: !registered,
}, async () => {
  const result = await checkBrandContrast(ROOT)
  // 每个范围都检查了徽标在 --background 上；有站点覆盖了浅色底色而不达标时这里会出现失败
  const onPage = result.failures.filter((f) => f.check === '状态配色 warning / --background')
  assert.deepEqual(onPage, [], FIX)
  const scoped = result.failures.filter((f) => f.check === CHECK).map((f) => f.scope)
  assert.deepEqual(scoped.sort(), ['site=east light', 'site=west light'], FIX)
})
