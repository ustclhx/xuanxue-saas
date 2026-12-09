/**
 * 日语详批的字形兜底表（annual-report-2027 示例复核：ja 示例 5 次生成有 2 次混入简体字「关」「书」，另有中文繁体「穩」）。
 * 只收一一对应的字形：左边的字在日语正文里只会是中文字形的误写，换成右边的日本字形不改词义。
 * 生成后兜底（guard.ts）按此替换，评测（evals/readings-annual/checks.ts）按同表拦截剩下的中文字形。
 */

/** 简体字形 → 日本字形：取自术语表 ja.json 顶层 banned 的「簡体字のみの字形」，没有一一对应日本字形的「们」「这」不收 */
export const JA_FROM_SIMPLIFIED =
  '运運势勢测測盘盤说説时時间間关関门門问問题題个個车車见見现現对対为為过過还還爱愛东東书書应応气気'

/** 中文繁体字形 → 日本字形（中国台湾、香港通行而日本已改用新字体的字） */
export const JA_FROM_TRADITIONAL =
  '穩穏戰戦藏蔵氣気歲歳權権德徳與与變変關関實実學学從従處処會会來来擇択戀恋樂楽輕軽體体讀読傳伝廣広經経濟済驛駅歸帰當当總総單単對対數数圖図價価營営應応黨党帶帯狀状轉転盡尽爭争靜静淺浅殘残錢銭聲声說説綠緑壓圧勞労榮栄顯顕觀観歡歓斷断繼継證証隨随險険驗験劍剣收収禮礼歷歴曆暦祿禄圓円擴拡齡齢惡悪舊旧號号縣県齒歯戲戯稅税狹狭濕湿溫温燈灯鐵鉄醫医藥薬參参雙双譯訳釋釈邊辺戶戸發発圍囲團団屬属專専嚴厳寶宝壽寿將将獨独稱称續続步歩涉渉每毎黃黄晚晩姬姫卽即'

function pairs(table: string): Map<string, string> {
  const chars = [...table]
  const map = new Map<string, string>()
  for (let i = 0; i < chars.length; i += 2) map.set(chars[i] as string, chars[i + 1] as string)
  return map
}

const SIMPLIFIED = pairs(JA_FROM_SIMPLIFIED)
const TRADITIONAL = pairs(JA_FROM_TRADITIONAL)

/** 正文中出现的中文繁体字形（评测拦截用，去重） */
export function chineseTraditionalGlyphs(text: string): string[] {
  return [...new Set([...text].filter((char) => TRADITIONAL.has(char)))]
}

/** 日语正文里的简体与中文繁体字形换成日本字形，返回替换个数 */
export function toJapaneseGlyphs(text: string): { text: string; count: number } {
  let count = 0
  const result = text.replace(/[㐀-鿿]/gu, (char) => {
    const japanese = SIMPLIFIED.get(char) ?? TRADITIONAL.get(char)
    if (!japanese) return char
    count++
    return japanese
  })
  return { text: result, count }
}
