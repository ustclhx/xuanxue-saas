/**
 * 日语详批的字形表（annual-report-2027 示例复核：ja 示例 5 次生成有 2 次混入简体字「关」「书」，另有中文繁体「穩」）。
 * - 简体字形：日语里没有合法用法（逐字核对不在 JIS X 0208 第一、第二水准），生成后兜底（guard.ts）一一换成日本字形，不改词。
 * - 中文繁体 / 旧字形：日本专名里合法存在（慶應義塾、氣志團），兜底不替换，只在评测里以 warn 提示（evals/readings-annual/checks.ts）。
 */

/**
 * 简体字形 → 日本字形：取自术语表 ja.json 顶层 banned 的「簡体字のみの字形」。
 * 不收「们」「这」（没有一一对应的日本字形）与「个」「气」（JIS X 0208 第二水准收录：「一个」、部首名「气がまえ」）。
 * 「气」在 ja.json 的 banned 里仍由评测拦截，只是兜底不改。
 */
export const JA_FROM_SIMPLIFIED =
  '运運势勢测測盘盤说説时時间間关関门門问問题題车車见見现現对対为為过過还還爱愛东東书書应応'

/** 中文繁体 / 旧字形：日本通行新字体，但专名里可能合法出现，只在评测里提示，不替换 */
export const JA_TRADITIONAL_GLYPHS =
  '穩戰藏氣歲權德與變關實學從處會來擇戀樂輕體讀傳廣經濟驛歸當總單對數圖價營應黨帶狀轉盡爭靜淺殘錢聲說綠壓勞榮顯觀歡斷繼證隨險驗劍收禮歷曆祿圓擴齡惡舊號縣齒戲稅狹濕溫燈鐵醫藥參雙譯釋邊戶發圍團屬專嚴寶壽將獨稱續步涉每黃晚姬卽'

const SIMPLIFIED = new Map<string, string>()
{
  const chars = [...JA_FROM_SIMPLIFIED]
  for (let i = 0; i < chars.length; i += 2)
    SIMPLIFIED.set(chars[i] as string, chars[i + 1] as string)
}
const TRADITIONAL = new Set(JA_TRADITIONAL_GLYPHS)

/** 正文中出现的中文繁体 / 旧字形（评测提示用，去重） */
export function chineseTraditionalGlyphs(text: string): string[] {
  return [...new Set([...text].filter((char) => TRADITIONAL.has(char)))]
}

/** 日语正文里的简体字形换成日本字形，返回替换个数；繁体 / 旧字形不动 */
export function toJapaneseGlyphs(text: string): { text: string; count: number } {
  let count = 0
  const result = text.replace(/[㐀-鿿]/gu, (char) => {
    const japanese = SIMPLIFIED.get(char)
    if (!japanese) return char
    count++
    return japanese
  })
  return { text: result, count }
}
