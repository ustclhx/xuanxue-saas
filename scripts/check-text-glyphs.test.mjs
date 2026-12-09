import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { bareGlyphs, checkTextGlyphs, inScope } from './check-text-glyphs.mjs'

const LEO = String.fromCodePoint(0x264c)
const VENUS = String.fromCodePoint(0x2640)
const TEXT = '︎'
const EMOJI = '️'

test('没带文字样式选择符或带了 U+FE0F 的星座符号报错，带 U+FE0E 的放行', () => {
  assert.deepEqual(bareGlyphs(`const a = '${LEO}'\nconst b = '${VENUS}'`), [
    { line: 1, glyph: LEO },
    { line: 2, glyph: VENUS },
  ])
  assert.deepEqual(bareGlyphs(`const a = '${LEO}${EMOJI}'`), [{ line: 1, glyph: LEO }])
  assert.deepEqual(bareGlyphs(`const a = '${LEO}${TEXT}'`), [])
  assert.deepEqual(bareGlyphs(`const a = '${LEO}\\uFE0E'`), [])
  // 本来就按文字显示的符号不管
  assert.deepEqual(bareGlyphs("const a = '☉ ☽ ℞'"), [])
})

test('注释里的符号不算，模板字符串和 JSX 文字照查', () => {
  assert.deepEqual(bareGlyphs(`// ${LEO}\n/* ${LEO}\n${VENUS} */\nconst a = 1 // ${LEO}`), [])
  // biome-ignore lint/suspicious/noTemplateCurlyInString: 样例是被检查的源码文本
  assert.deepEqual(bareGlyphs('const a = `${x} // ' + LEO + '`'), [{ line: 1, glyph: LEO }])
  assert.deepEqual(bareGlyphs(`const a = <span>${LEO}</span>`), [{ line: 1, glyph: LEO }])
  assert.deepEqual(bareGlyphs(`{"a": "// ${LEO}"}`, 'x.json'), [{ line: 1, glyph: LEO }])
})

test('只查源码与文案，测试、内容正文与定义文件不查；已删除未暂存的文件跳过', () => {
  assert.equal(inScope('apps/web/src/features/tools/hub/copy.ts'), true)
  assert.equal(inScope('apps/web/messages/en/landing.json'), true)
  assert.equal(inScope('packages/ui/src/text-glyph.ts'), false)
  assert.equal(inScope('apps/web/src/features/marketing/home-hub/landing-page.test.tsx'), false)
  assert.equal(inScope('apps/web/content/western-zodiac/en/aries.mdx'), false)
  const root = mkdtempSync(join(tmpdir(), 'text-glyphs-'))
  try {
    writeFileSync(join(root, 'a.ts'), '')
    assert.deepEqual(checkTextGlyphs(root, ['apps/web/src/deleted.ts']), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
