import { describe, expect, it } from 'vitest'
import { textGlyphs, ZODIAC_GLYPHS } from '../src/text-glyph.ts'

describe('textGlyphs', () => {
  it('会画成彩色表情的符号补上 U+FE0E，已带选择符的与普通线条字形不动', () => {
    expect(textGlyphs('♈ Aries, ♀ and ♂')).toBe('♈︎ Aries, ♀︎ and ♂︎')
    expect(textGlyphs('♌︎ ♌️')).toBe('♌︎ ♌️')
    expect(textGlyphs('☉ ☽ ℞')).toBe('☉ ☽ ℞')
  })

  it('十二星座符号都带 U+FE0E', () => {
    expect(ZODIAC_GLYPHS).toHaveLength(12)
    for (const [index, glyph] of ZODIAC_GLYPHS.entries())
      expect(glyph).toBe(`${String.fromCodePoint(0x2648 + index)}︎`)
  })
})
