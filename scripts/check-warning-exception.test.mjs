// 项目守卫：brandContrast 中「状态配色 warning / --surface-2」例外的成立条件（设计师 2026-12-03 决定不改品牌色）。
// 例外成立的前提是「未完成」徽标在 xuanxue 里实际落在白底上：应用区为顶部布局，对话页底色是 --background（浅色 #ffffff）。
// 任一前提变化时本测试失败，例外随之失效，按报错改色。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const ROOT = join(import.meta.dirname, '..')
const read = (path) => readFileSync(join(ROOT, path), 'utf8')
const CHECK = '状态配色 warning / --surface-2'
const FIX =
  '例外不再成立：把 apps/web/src/styles/brand.css 浅色 :root[data-site] 的 --warning 改为 #875700，' +
  '并在 :root.dark[data-site] 写回 #fcd34d（前后图见私有证据库 xuanxue-sync-0.13.0/warning-color/），' +
  '提交使用者确认后删除 scripts/check-ui.allow.local.json 中的这条例外与本测试。'

const registered = JSON.parse(read('scripts/check-ui.allow.local.json')).brandContrast?.some(
  (entry) => entry.check === CHECK,
)

test('warning 例外的前提：应用区为顶部布局', { skip: !registered }, () => {
  assert.match(read('template.config.ts'), /appLayout:\s*'topbar'/, FIX)
})

test('warning 例外的前提：顶部布局下对话页底色是 --background，且浅色为白色', {
  skip: !registered,
}, () => {
  assert.match(
    read('apps/web/src/features/ai/chat-page.tsx'),
    /inShell \? 'bg-surface-2' : 'bg-background'/,
    FIX,
  )
  const brand = read('apps/web/src/styles/brand.css')
  assert.match(brand, /--background:\s*var\(--bg\);/, FIX)
  assert.match(brand, /:root\[data-site\] \{[^}]*--bg:\s*#ffffff;/, FIX)
})
