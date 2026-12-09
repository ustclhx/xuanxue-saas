import { describe, expect, it } from 'vitest'
import { textGlyphs, ZODIAC_GLYPHS } from '../src/text-glyph.ts'

// 选择符不可见，按码位拼出来，读测试时不会看错
const TEXT = String.fromCodePoint(0xfe0e)
const EMOJI = String.fromCodePoint(0xfe0f)
const ARIES = String.fromCodePoint(0x2648)
const LEO = String.fromCodePoint(0x264c)
const VENUS = String.fromCodePoint(0x2640)
const MARS = String.fromCodePoint(0x2642)

describe('textGlyphs', () => {
  it('会画成彩色表情的符号补上 U+FE0E，U+FE0F 换成 U+FE0E，普通线条字形不动', () => {
    expect(textGlyphs(`${ARIES} Aries, ${VENUS} and ${MARS}`)).toBe(
      `${ARIES}${TEXT} Aries, ${VENUS}${TEXT} and ${MARS}${TEXT}`,
    )
    expect(textGlyphs(`${LEO}${TEXT} ${LEO}${EMOJI}`)).toBe(`${LEO}${TEXT} ${LEO}${TEXT}`)
    const lineGlyphs = String.fromCodePoint(0x2609, 0x20, 0x263d, 0x20, 0x211e)
    expect(textGlyphs(lineGlyphs)).toBe(lineGlyphs)
  })

  it('十二星座符号都带 U+FE0E', () => {
    expect(ZODIAC_GLYPHS).toHaveLength(12)
    for (const [index, glyph] of ZODIAC_GLYPHS.entries())
      expect(glyph).toBe(`${String.fromCodePoint(0x2648 + index)}${TEXT}`)
  })
})
