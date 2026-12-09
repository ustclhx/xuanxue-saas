// 星座等占星符号按文字样式显示。♈–♓、⛎ 在 Unicode 里默认按彩色表情显示，♀ ♂ 也有表情变体：
// 苹果等平台会把它们画成紫色方块的彩色表情，与 ☉ ☽ ℞ 等线条字形不是一套。紧跟 U+FE0E（文字样式选择符）
// 后按字体里的线条字形显示，对读屏无影响。
// 页面上显示的这些符号一律从这里取：常量用 ZODIAC_GLYPHS，任意文本（内容正文、报告正文）过一遍 textGlyphs。
// 源码与文案里直接写这些符号而后面没跟 U+FE0E 时，`pnpm check` 的 scripts/check-text-glyphs.mjs 会报错。

/** 会被画成彩色表情的占星符号（♈–♓、⛎、♀、♂），后面已带 U+FE0E / U+FE0F 的不再处理 */
const EMOJI_CAPABLE = /([♈-♓⛎♀♂])(?![︎️])/g

/** 给文本中会被画成彩色表情的占星符号补上 U+FE0E，其余字符原样保留 */
export function textGlyphs(text: string): string {
  return text.replace(EMOJI_CAPABLE, '$1︎')
}

/** 十二星座符号（白羊到双鱼），已带 U+FE0E */
export const ZODIAC_GLYPHS: readonly string[] = [
  '♈',
  '♉',
  '♊',
  '♋',
  '♌',
  '♍',
  '♎',
  '♏',
  '♐',
  '♑',
  '♒',
  '♓',
].map(textGlyphs)
