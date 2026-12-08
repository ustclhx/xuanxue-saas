import type { SpreadId } from '@xuanxue/tarot'
import { type AppLocale, type Assert, type Covers, WEST_LOCALES } from '../../i18n/locales.ts'
import { localeText } from '../../i18n/split-messages.ts'
import type { ToolRoute } from '../registry.ts'

/**
 * 塔罗牌阵页路由（openspec add-tarot-reading 决策 5）：西方站 `/tarot/…`，东方站 `/塔羅/…`、`/타로/…`。
 * 注册表、预渲染与站点地图都从这里读取，因此只引用类型，不引用任何运行时模块。
 */
export type TarotLocale = AppLocale
// 塔罗在全部语言提供：加语言时下面的覆盖检查与 Record<TarotLocale, …> 在类型检查时要求补登记
export const TAROT_LOCALES = [
  'en',
  'zh-Hant',
  'zh-Hans',
  'ko',
  'es',
  'ja',
] as const satisfies readonly TarotLocale[]
export type _TarotLocalesCoverConfig = Assert<Covers<(typeof TAROT_LOCALES)[number], AppLocale>>

/** 牌阵顺序：三张牌是主牌阵（根路径），其余为子路径；互导矩阵按此顺序排列 */
export const TAROT_SPREADS: readonly SpreadId[] = [
  'three-card',
  'daily',
  'yes-or-no',
  'celtic-cross',
]

export const TAROT_ROOTS: Readonly<Record<TarotLocale, string>> = {
  en: '/tarot',
  'zh-Hant': '/塔羅',
  'zh-Hans': '/塔罗',
  ko: '/타로',
  // 西班牙语与英语共用 `/tarot` 路径段（带 `/es` 前缀），文件路由按当前语言区分（route-head.ts sharedTarotLocale）
  es: '/tarot',
  // 关键词地图 ja.md（使用者 2026-11-20 批准）
  ja: '/タロット',
}

// 子路径段；三张牌为空，即根路径
const SLUGS: Readonly<Record<SpreadId, Readonly<Record<TarotLocale, string>>>> = {
  'three-card': { en: '', 'zh-Hant': '', 'zh-Hans': '', ko: '', es: '', ja: '' },
  daily: {
    en: 'daily',
    'zh-Hant': '每日一張',
    'zh-Hans': '每日一张',
    ko: '오늘의-카드',
    es: 'carta-del-dia',
    ja: '一枚引き',
  },
  'yes-or-no': {
    en: 'yes-or-no',
    'zh-Hant': '是非',
    'zh-Hans': '是非',
    ko: '예-아니오',
    es: 'si-o-no',
    ja: 'イエスノー',
  },
  'celtic-cross': {
    en: 'celtic-cross',
    'zh-Hant': '凱爾特十字',
    'zh-Hans': '凯尔特十字',
    ko: '켈틱-크로스',
    es: 'cruz-celta',
    ja: 'ケルト十字',
  },
}

// v1 语言的 Title 兼导航名；新语言这里是导航名与主词（titleMain，取术语表 anchors），Title 见 SEO_TITLES
const TITLES: Readonly<Record<SpreadId, Readonly<Record<TarotLocale, string>>>> = {
  // 入口页负责各语言的免费塔罗主词（openspec content-growth-phase1 决策 6），三张牌退为副词
  'three-card': {
    en: 'Free Tarot Reading',
    'zh-Hant': '免費塔羅牌占卜',
    'zh-Hans': '免费塔罗占卜',
    ko: '무료 타로',
    es: 'Tarot gratis',
    ja: '無料タロット占い',
  },
  daily: {
    en: 'Card of the Day',
    'zh-Hant': '每日一張塔羅',
    'zh-Hans': '每日一张塔罗',
    ko: '오늘의 타로 카드',
    es: 'Tarot del día',
    ja: 'タロット一枚引き',
  },
  'yes-or-no': {
    en: 'Yes or No Tarot',
    'zh-Hant': '是非塔羅',
    'zh-Hans': '是非塔罗',
    ko: '예/아니오 타로',
    es: 'Tarot sí o no',
    ja: 'イエス・ノー占い',
  },
  'celtic-cross': {
    en: 'Celtic Cross Tarot',
    'zh-Hant': '凱爾特十字塔羅',
    'zh-Hans': '凯尔特十字塔罗',
    ko: '켈틱 크로스 타로',
    es: 'Tirada de la cruz celta',
    ja: 'ケルト十字スプレッド',
  },
}

// 新语言的描述在客户端构建中移出首页脚本、按语言加载（localeText，add-locales-eu-ja 决策 11）；
// 注册表直接引用各牌阵的这个对象（不复制），加载后写回的条目随之可见
const DESCRIPTIONS: Readonly<Record<SpreadId, Readonly<Record<TarotLocale, string>>>> = localeText({
  'three-card': {
    en: 'Free tarot reading, no sign-up: shuffle, cut and reveal three Rider–Waite–Smith cards for past, present and future, each card explained. For reflection only.',
    'zh-Hant':
      '線上免費塔羅牌占卜，免註冊。先在心裡想好問題，洗牌、切牌後依序翻開三張偉特塔羅牌，分別對應過去、現在與未來。可逐張查看正位與逆位的傳統牌義，結果僅供參考。',
    'zh-Hans':
      '免费塔罗占卜，不用注册：默念问题后洗牌、切牌，翻开过去、现在、未来三张伟特塔罗牌，每张附正逆位牌义与关键词；只想问一件事，也可以改抽每日一张。仅供参考。',
    ko: '회원가입 없이 무료 타로를 보세요. 질문을 떠올리고 카드를 섞어 나눈 뒤 과거·현재·미래 카드 세 장을 뒤집으세요. 전통 타로의 정방향·역방향 풀이는 참고용입니다.',
    es: 'Tarot gratis y sin registro: baraja, corta y descubre pasado, presente y futuro con 3 cartas del mazo Rider–Waite. Solo como referencia para reflexionar.',
    ja: '無料のタロット占い。スリーカードで過去・現在・未来の3枚を引き、ライダー版の絵柄とキーワードで今の悩みを整理します。結果は参考としてご覧ください。',
  },
  daily: {
    en: 'Draw one free tarot card of the day as a theme to reflect on, with upright and reversed keywords.',
    'zh-Hant': '每天免費抽一張塔羅牌，作為今日省思的主題，附正位與逆位關鍵詞。',
    'zh-Hans': '每天免费抽一张塔罗牌，作为今日省思的主题，附正位与逆位关键词。',
    ko: '매일 무료로 타로 카드 한 장을 뽑아 오늘 돌아볼 주제로 삼아 보세요. 정방향·역방향 키워드를 함께 보여 줍니다.',
    es: 'Tarot del día gratis: saca una carta y tómala como tema para pensar hoy, con sus palabras clave al derecho e invertida.',
    ja: 'タロット一枚引きを無料で。今日の一枚を引いて、正位置・逆位置のキーワードから一日のテーマを考えます。予言ではなく、ふり返りのヒントとしてどうぞ。',
  },
  'yes-or-no': {
    en: 'Free yes or no tarot: draw one card and see Yes, No or Maybe from a fixed, published card mapping.',
    'zh-Hant': '免費是非塔羅：抽一張牌，依公開的固定對照表顯示「是／否／也許」與判定依據。',
    'zh-Hans': '免费是非塔罗：抽一张牌，依公开的固定对照表显示「是／否／也许」与判定依据。',
    ko: '무료 예/아니오 타로: 카드 한 장을 뽑고 공개된 고정 대응표에 따른 예·아니요·아마도와 그 근거를 확인하세요.',
    es: 'Tarot sí o no gratis con 1 carta: la respuesta Sí, No o Quizás sale de una tabla fija y pública de cartas, con su explicación.',
    ja: 'タロットのイエスノー占いを無料で。1枚引くと、公開している固定の対応表からイエス・ノー・どちらとも言えないとその理由を表示します。',
  },
  'celtic-cross': {
    en: 'Free Celtic Cross tarot: a ten-card spread for exploring a situation in depth, with every position explained.',
    'zh-Hant': '免費凱爾特十字塔羅：十張牌的經典牌陣，逐一說明每個牌位，深入梳理一個處境。',
    'zh-Hans': '免费凯尔特十字塔罗：十张牌的经典牌阵，逐一说明每个牌位，深入梳理一个处境。',
    ko: '무료 켈틱 크로스 타로: 열 장으로 상황을 깊이 살펴보는 고전 배열이며, 모든 자리의 의미를 설명합니다.',
    es: 'Tirada cruz celta gratis: diez cartas para mirar a fondo una situación, con el significado de cada una de las 10 posiciones.',
    ja: 'ケルト十字スプレッドを無料で。10枚の位置ごとの意味と読み方を解説し、ひとつの悩みを多角的に整理します。未来を予言するものではありません。',
  },
})

/**
 * 牌阵页的 SEO 标题（不含站名）：默认与导航名称相同；关键词地图另定 Title 的语言在这里登记
 * （ja：使用者 2026-11-20 批准的关键词地图 ja.md §4–7；es：关键词地图 es；三张牌入口页的 en、zh、ko：
 * content-growth-phase1 决策 6）。
 */
const SEO_TITLES: Readonly<Record<SpreadId, Readonly<Partial<Record<TarotLocale, string>>>>> =
  localeText({
    'three-card': {
      // en、zh、ko：content-growth-phase1 决策 6（主词在 Title 开头，三张牌作副词）
      en: 'Free Tarot Reading: Past, Present and Future',
      'zh-Hant': '免費塔羅牌占卜｜線上抽三張牌，依傳統牌義解讀',
      'zh-Hans': '免费塔罗占卜：三张牌看过去、现在与未来',
      ko: '무료 타로 | 쓰리 카드로 보는 과거·현재·미래',
      es: 'Tarot gratis: pasado, presente y futuro',
      ja: '無料タロット占い｜スリーカードで過去・現在・未来',
    },
    daily: {
      es: 'Tarot del día: tu carta del día gratis',
      ja: 'タロット一枚引き 無料｜今日の一枚',
    },
    'yes-or-no': {
      es: 'Tarot sí o no gratis con 1 carta',
      ja: 'タロット イエスノー占い 無料｜1枚で答え',
    },
    'celtic-cross': {
      es: 'Tirada cruz celta gratis: 10 posiciones',
      ja: 'ケルト十字スプレッド｜10枚の位置と読み方',
    },
  })

export function tarotSeoTitle(spread: SpreadId, locale: TarotLocale): string {
  return SEO_TITLES[spread][locale] ?? tarotTitle(spread, locale)
}

/**
 * 东方站根路径英文的牌阵页（openspec add-locales-eu-ja 5b，关键词地图方案 A）：与西方站英文分主词——
 * 「past present future」「one card pull」「pick a card」「Celtic Cross spread positions」，路径在 `/tarot-spreads`。
 * 同一语言在两站各有一套页面，路径、标题与描述按站点取；其他语言两站共用。
 */
export const EAST_EN_TAROT_ROOT = '/tarot-spreads'
const EAST_EN_SLUGS: Readonly<Record<SpreadId, string>> = {
  'three-card': '',
  daily: 'one-card',
  'yes-or-no': 'pick-a-card',
  'celtic-cross': 'celtic-cross',
}
const EAST_EN_NAV: Readonly<Record<SpreadId, string>> = {
  'three-card': 'Past, Present, Future Tarot',
  daily: 'One Card Tarot Pull',
  'yes-or-no': 'Pick a Card Tarot',
  'celtic-cross': 'Celtic Cross Spread',
}

type TarotSite = 'east' | 'west'

/** 语言的塔罗页面所在站点（en 归西方站；东方站根路径英文由调用方显式传 `site`） */
export function tarotSite(locale: TarotLocale): TarotSite {
  return (WEST_LOCALES as readonly string[]).includes(locale) ? 'west' : 'east'
}
/** 东方站根路径英文：站点为东方站且语言为 en */
const eastEnglish = (locale: TarotLocale, site?: TarotSite) => site === 'east' && locale === 'en'

/** 牌阵页路径（不含语言前缀）；`site` 只影响 en（东方站根路径英文） */
export function tarotPath(spread: SpreadId, locale: TarotLocale, site?: TarotSite): string {
  if (eastEnglish(locale, site)) {
    const slug = EAST_EN_SLUGS[spread]
    return slug ? `${EAST_EN_TAROT_ROOT}/${slug}` : EAST_EN_TAROT_ROOT
  }
  const slug = SLUGS[spread][locale]
  return slug ? `${TAROT_ROOTS[locale]}/${slug}` : TAROT_ROOTS[locale]
}

/** 当前语言下子路径段对应的牌阵；根路径为三张牌，其他语言的路径段不匹配 */
export function spreadForSlug(
  locale: TarotLocale,
  slug?: string,
  site?: TarotSite,
): SpreadId | undefined {
  const value = slug ?? ''
  return TAROT_SPREADS.find((spread) =>
    eastEnglish(locale, site) ? EAST_EN_SLUGS[spread] === value : SLUGS[spread][locale] === value,
  )
}

/** 牌阵的导航名与面包屑名（v1 语言即 Title） */
export function tarotTitle(spread: SpreadId, locale: TarotLocale): string {
  return TITLES[spread][locale]
}

/** 导航名与面包屑（主词）：东方站英文为短主词，其他语言与标题相同 */
export function tarotNavTitle(spread: SpreadId, locale: TarotLocale, site?: TarotSite): string {
  return eastEnglish(locale, site) ? EAST_EN_NAV[spread] : TITLES[spread][locale]
}

export function tarotDescription(spread: SpreadId, locale: TarotLocale): string {
  return DESCRIPTIONS[spread][locale]
}

/** 牌阵页在本站各语言下的地址（hreflang）：东方站页面的 en 指向东方站根路径英文 */
export function tarotAlternates(spread: SpreadId, site: TarotSite): Record<string, string> {
  return Object.fromEntries(TAROT_LOCALES.map((l) => [l, tarotPath(spread, l, site)]))
}

function byLocale(value: (locale: TarotLocale) => string): Record<TarotLocale, string> {
  return {
    en: value('en'),
    'zh-Hant': value('zh-Hant'),
    'zh-Hans': value('zh-Hans'),
    ko: value('ko'),
    es: value('es'),
    ja: value('ja'),
  }
}

/**
 * 每个牌阵在两站各登记一条：同一组路径互为 hreflang，站点地图与预渲染按所属站点的语言筛选。
 * en 按站点分开：西方站 `/tarot/…`，东方站根路径英文 `/tarot-spreads/…`（5b）。
 * 只有主牌阵进页头导航，其余牌阵经页内互导矩阵到达。
 */
export const TAROT_TOOL_ROUTES: readonly ToolRoute[] = TAROT_SPREADS.flatMap((spread) =>
  (['west', 'east'] as const).map((site) => ({
    id: `tarot-${spread}`,
    site,
    paths: byLocale((locale) => tarotPath(spread, locale, site)),
    titles: byLocale((locale) => tarotNavTitle(spread, locale, site)),
    // 直接引用（不复制）：新语言的描述按语言加载后写回同一对象。东方站英文条目的 en 描述不用于页面
    // （publicPages 另一站点的同语言页面以导航名代替，llms.txt 不列描述；页面 head 取 features/east-en 的文案）
    descriptions: DESCRIPTIONS[spread],
    ...(spread === 'three-card' ? {} : { nav: false }),
  })),
)
