// 星座等占星符号按文字样式显示。♈–♓、⛎ 在 Unicode 里默认按彩色表情显示，♀ ♂ 也有表情变体：
// 苹果等平台会把它们画成紫色方块的彩色表情，与 ☉ ☽ ℞ 等线条字形不是一套。紧跟 U+FE0E（文字样式选择符）
// 后按字体里的线条字形显示，对读屏无影响。
// 只用于代码里由我们自己输出的字形（工具卡、星座页大字形、出生星盘标签等）：常量用 ZODIAC_GLYPHS，拼出来的用 textGlyphs。
// 正文（内容、报告、对话）不改写文字，由全局样式 font-variant-emoji: text 处理（globals.css 的 body）。
// 代码里直接写这些符号而后面没跟 U+FE0E（或跟的是 U+FE0F）时，`pnpm check` 的 scripts/check-text-glyphs.mjs 会报错。

/** 会被画成彩色表情的占星符号（♈–♓、⛎、♀、♂）；已跟 U+FE0F（表情样式）的换成 U+FE0E，已跟 U+FE0E 的不动 */
const EMOJI_CAPABLE = /([\u2648-\u2653\u26CE\u2640\u2642])\uFE0F?(?!\uFE0E)/g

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
