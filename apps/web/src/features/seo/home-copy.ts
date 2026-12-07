// 首页 SEO 文案（标题、描述）与默认分享图副标题：staticPage('/') 与分享卡片共用。
// 独立成小模块，分享卡片版式只依赖这里，不把 metadata.ts 拉进分享卡片的服务端模块图。
// 项目文案（模板 0.4.1 升级说明：改过首页标题的项目在本文件保留自己的文案）：
// 东方站三种语言描述八字、紫微、塔罗等本站体系，西方站英文描述数字命理与塔罗。
// 标题为品牌名加品类主词（openspec separate-landing-homepage design.md D3，使用者 2026-11-17 确认）：
// 首页是品牌落地页，工具主词由各主工具页承接；pageHead 见到标题已含站名，不再追加（D3a）。
// 西方站标题改为品类主词在前、站名在后，并去掉「Life Path Number Calculator」，由 /life-path-number 独占该词；
// 东方站繁简描述各写一版（句序与说法不同，不是字形转换）（openspec seo-fix-tdk-links 决策 3，使用者任务 task.md §2.3、§2.7）。
// 新语言（v1 之后）的条目在客户端构建中移出首页脚本、按语言加载（localeText，add-locales-eu-ja 决策 11）。
// 分享图副标题与品牌名并排显示（「品牌名 · 标语」），因此单独保留不含品牌名的标语。
import { localeText } from '../i18n/split-messages.ts'

const HOME_COPY: Readonly<
  Record<string, readonly [title: string, description: string, tagline: string]>
> = localeText({
  en: [
    'Numerology & Tarot Calculators, Free | Arcanumber',
    'Life Path, numerology chart, name numerology and tarot spreads, calculated by traditional rules in your browser. For reference and self-reflection.',
    'Free numerology and tarot tools',
  ],
  'zh-Hant': [
    '干支日｜免費八字排盤、紫微斗數、八字合盤與塔羅占卜（免註冊）',
    '想讀懂自己的命盤？免註冊輸入生辰，就能免費排出八字四柱、五行喜用神、大運流年與紫微斗數十二宮，也能看八字合盤、查農民曆與每日運勢，或抽三張牌塔羅；依傳統規則計算、步驟公開，僅供參考與潛意識探索。',
    '八字排盤、紫微斗數與塔羅',
  ],
  'zh-Hans': [
    '干支日｜免费八字排盘、紫微斗数与塔罗',
    '干支日提供免费八字排盘、紫微斗数排盘与三张牌塔罗占卜：输入出生日期和时辰，按传统规则排出四柱命盘、十二宫与大运流年，每步计算都看得到，仅供参考与潜意识探索。',
    '八字排盘、紫微斗数与塔罗',
  ],
  ko: [
    '간지데이 | 무료 만세력·사주궁합·타로 (토정비결·오늘의 운세)',
    '회원가입 없이 생년월일시로 무료 만세력(사주팔자·오행·대운)을 보고, 사주궁합·띠궁합·타로·토정비결도 확인하세요. 전통 규칙으로 브라우저에서 계산하며 참고와 자기 탐색용입니다.',
    '무료 만세력·사주·타로',
  ],
  // 西班牙语（add-locales-eu-ja 关键词地图 es §1）：品类主词「numerología y tarot」，Title 内含站名
  es: [
    'Arcanumber: numerología y tarot gratis, paso a paso',
    'Calcula gratis tu número de vida, tu carta numerológica y el significado de tu nombre, o saca una tirada de tarot. Reglas tradicionales, solo como referencia.',
    'Numerología y tarot gratis',
  ],
  // 关键词地图 ja.md §1（使用者 2026-11-20 批准）：主词「生年月日 占い 無料」，标题含站名
  ja: [
    '干支日｜生年月日で占う無料の四柱推命・紫微斗数・タロット',
    '生年月日と出生時間から、四柱推命の命式と紫微斗数の命盤を無料で作成。タロット占いもできます。伝統的な方法に基づく計算で、結果は参考としてご覧ください。',
    '無料の四柱推命・紫微斗数・タロット',
  ],
})

const copyOf = (locale: string) => HOME_COPY[locale] ?? HOME_COPY.en ?? ['', '', '']

/** 未登记的语言回退到英文（西方站）文案 */
export function homePageCopy(locale: string): [title: string, description: string] {
  const [title, description] = copyOf(locale)
  return [title, description]
}

/** 默认分享图副标题中的标语（不含品牌名）；未登记的语言回退到英文 */
export function homeTagline(locale: string): string {
  return copyOf(locale)[2]
}
