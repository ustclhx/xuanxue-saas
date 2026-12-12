import type { EastLocale } from '../../i18n/locales.ts'
/**
 * 东方站排盘页面的 slug ↔ 页面映射（openspec add-bazi-saju-chart 决策 7）：
 * 路由文件用 `$slug` 参数，中文 / 韩文路径段直接使用 Unicode，生成链接时由 toolHref 统一 encodeURI。
 * 八字排盤 / 만세력主工具页也在这里（openspec separate-landing-homepage design.md D1）：
 * 工具从语言首页迁到关键词 URL，`bazi` 在中文渲染八字排盤、在韩语渲染만세력；语言首页是品牌落地页，
 * 由 routes/index.tsx 渲染。
 * 预渲染与注册表也会引用路径，因此不引用任何运行时模块。
 */
export type EasternPageId = 'bazi' | 'ziwei' | 'mingpan' | 'gunghap' | 'day-master'

/**
 * 日干（日主）查询入口页（geo-chatgpt tasks.md 补充 12-04 第二条）：各语言用当地主词作路径段，
 * 在排盘引擎上只突出日干，再引到完整排盘。地址只在这里定义，注册表、noindex 开关与路由都从这里读取。
 */
export const DAY_MASTER_PATHS = {
  ko: '/일간',
  'zh-Hant': '/日主查詢',
  ja: '/日干',
  en: '/day-master-calculator',
} as const

/**
 * 东方站根路径英文的工具页（openspec add-locales-eu-ja 5b，关键词地图 keyword-maps/east-en.md）：
 * 无语言前缀，只在东方站存在（西方站同路径由站点守卫返回 404）
 */
export const EAST_EN_TOOL_PATHS = {
  bazi: '/bazi-calculator',
  ziwei: '/zi-wei-dou-shu',
  gunghap: '/bazi-compatibility',
} as const

/** 东方站排盘页的语言：东方站各语言与东方站根路径英文 */
export type EasternPageLocale = EastLocale | 'en'

export const EASTERN_PAGES: readonly {
  readonly id: EasternPageId
  readonly locale: EasternPageLocale
  readonly slug: string
}[] = [
  { id: 'bazi', locale: 'zh-Hant', slug: '八字排盤' },
  { id: 'ziwei', locale: 'zh-Hant', slug: '紫微斗數排盤' },
  { id: 'mingpan', locale: 'zh-Hant', slug: '命盤查詢' },
  { id: 'gunghap', locale: 'zh-Hant', slug: '八字合盤' },
  { id: 'bazi', locale: 'zh-Hans', slug: '八字排盘' },
  { id: 'ziwei', locale: 'zh-Hans', slug: '紫微斗数排盘' },
  { id: 'mingpan', locale: 'zh-Hans', slug: '命盘查询' },
  { id: 'gunghap', locale: 'zh-Hans', slug: '八字合盘' },
  { id: 'bazi', locale: 'ko', slug: '만세력' },
  { id: 'gunghap', locale: 'ko', slug: '사주궁합' },
  // 关键词地图 ja.md §2–3（使用者 2026-11-20 批准）：日语主词即路径段
  { id: 'bazi', locale: 'ja', slug: '四柱推命' },
  { id: 'ziwei', locale: 'ja', slug: '紫微斗数' },
  { id: 'gunghap', locale: 'ja', slug: '四柱推命相性' },
  // 东方站英文：路由 `/$slug` 只在东方站匹配（西方站由站点守卫 404，见 features/east-en/paths.ts）
  { id: 'bazi', locale: 'en', slug: EAST_EN_TOOL_PATHS.bazi.slice(1) },
  { id: 'ziwei', locale: 'en', slug: EAST_EN_TOOL_PATHS.ziwei.slice(1) },
  { id: 'gunghap', locale: 'en', slug: EAST_EN_TOOL_PATHS.gunghap.slice(1) },
  ...Object.entries(DAY_MASTER_PATHS).map(([locale, path]) => ({
    id: 'day-master' as const,
    locale: locale as EasternPageLocale,
    slug: path.slice(1),
  })),
]

/** 路由参数可能是已解码的 Unicode，也可能保留百分号编码，两者都接受 */
export function easternPageOf(locale: string, slug: string): EasternPageId | undefined {
  let decoded = slug
  try {
    decoded = decodeURIComponent(slug)
  } catch {
    // 非法编码按原样比较
  }
  return EASTERN_PAGES.find((page) => page.locale === locale && page.slug === decoded)?.id
}

/** 长尾概念页（tasks.md 4.1–4.2 实现）：结果区块链接到对应说明 */
export const CONCEPT_SLUGS = {
  'zh-Hant': {
    base: '八字',
    luck: '大運',
    'useful-god': '喜用神',
    elements: '五行',
    strength: '身強身弱',
    void: '空亡',
    shensha: '神煞',
    weight: '八字重量',
    'ten-gods': '十神',
  },
  'zh-Hans': {
    base: '八字',
    luck: '大运',
    'useful-god': '喜用神',
    elements: '五行',
    strength: '身强身弱',
    void: '空亡',
    shensha: '神煞',
    weight: '八字重量',
    'ten-gods': '十神',
  },
  ko: {
    base: '사주',
    luck: '대운',
    'useful-god': '용신',
    elements: '오행',
    strength: '신강신약',
    void: '공망',
    shensha: '신살',
    'day-pillar': '일주',
    'ten-gods': '십신',
  },
} as const

export type ConceptKey =
  | keyof (typeof CONCEPT_SLUGS)['zh-Hant']
  | keyof (typeof CONCEPT_SLUGS)['ko']

/** 概念页路径（不含语言前缀）；该语言没有此概念时返回 undefined */
export function conceptPath(locale: string, key: Exclude<ConceptKey, 'base'>): string | undefined {
  const slugs: Readonly<Record<string, string>> | undefined =
    CONCEPT_SLUGS[locale as keyof typeof CONCEPT_SLUGS]
  const slug = slugs?.[key]
  return slugs && slug ? `/${slugs.base}/${slug}` : undefined
}
