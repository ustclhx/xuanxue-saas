import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bareGlyphs, inScope } from './check-text-glyphs.mjs'

test('没带文字样式选择符的星座符号报错，带了的放行', () => {
  assert.deepEqual(bareGlyphs("const a = '♌'\nconst b = '♀'"), [
    { line: 1, glyph: '♌' },
    { line: 2, glyph: '♀' },
  ])
  assert.deepEqual(bareGlyphs("const a = '♌︎'"), [])
  assert.deepEqual(bareGlyphs("const a = '♌\\uFE0E'"), [])
  assert.deepEqual(bareGlyphs("const a = '♌️'"), [])
  // 本来就按文字显示的符号不管
  assert.deepEqual(bareGlyphs("const a = '☉ ☽ ℞'"), [])
})

test('只查源码与文案，测试和内容正文不查', () => {
  assert.equal(inScope('apps/web/src/features/tools/hub/copy.ts'), true)
  assert.equal(inScope('apps/web/messages/en/landing.json'), true)
  assert.equal(inScope('packages/ui/src/lib/markdown.ts'), true)
  assert.equal(inScope('packages/ui/src/text-glyph.ts'), false)
  assert.equal(inScope('apps/web/src/features/marketing/home-hub/landing-page.test.tsx'), false)
  assert.equal(inScope('apps/web/content/western-zodiac/en/aries.mdx'), false)
  assert.equal(inScope('packages/ui/test/markdown.test.ts'), false)
})
