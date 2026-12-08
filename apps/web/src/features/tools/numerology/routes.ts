import { localeText } from '../../i18n/split-messages.ts'
import { ANGEL_HUB_PATHS } from '../../west-content/angel-numbers/paths.ts'
import { PERSONAL_YEAR_PATHS } from '../../west-content/personal-year/paths.ts'
import type { ToolRoute } from '../registry.ts'

/**
 * 西方站数字命理页面（openspec add-numerology-tools specs/numerology-pages）的路径与 SEO 文案。
 * 预渲染、站点地图与工具注册表都从这里读取，因此不引用任何运行时模块（与 registry.ts 相同）。
 * 路径不带末尾 `/`：路由器与 Paraglide 都按 trailingSlash: 'never' 规范化。
 */
export const LIFE_PATH_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 22, 33] as const
export type LifePathValue = (typeof LIFE_PATH_NUMBERS)[number]

/** 英语（西方站默认语言）：英文页面与只在英语提供的入口（如每日数字页）使用 */
export const NUMEROLOGY_LOCALE = 'en'

/**
 * 提供数字命理页面的语言（openspec add-locales-eu-ja 决策 2、9）：西班牙语路径段用去变音符的本地关键词，
 * 页面与英语一一对应、互为 hreflang（注册表 paths）。
 */
export const NUMEROLOGY_LOCALES = ['en', 'es'] as const
export type NumerologyLocale = (typeof NUMEROLOGY_LOCALES)[number]

export function isNumerologyLocale(locale: string): locale is NumerologyLocale {
  return (NUMEROLOGY_LOCALES as readonly string[]).includes(locale)
}

/** 各语言的路径段：Life Path 工具页（数字页在其下）、四个工具内页、两个枢纽页与入门页 */
const PATHS = {
  en: {
    'life-path': '/life-path-number',
    'numerology-calculator': '/numerology-calculator',
    'numerology-chart': '/numerology-chart',
    'name-numerology': '/name-numerology',
    'life-path-compatibility': '/life-path-compatibility',
    'destiny-number': '/destiny-number',
    'soul-urge-number': '/soul-urge-number',
    // 数字命理入门页（openspec content-growth-phase1 决策 7），主词「what is numerology」
    numerology: '/numerology',
  },
  es: {
    'life-path': '/numero-de-vida',
    'numerology-calculator': '/calculadora-numerologia',
    'numerology-chart': '/carta-numerologica',
    'name-numerology': '/numerologia-del-nombre',
    'life-path-compatibility': '/compatibilidad-numerologica',
    'destiny-number': '/numero-del-destino',
    'soul-urge-number': '/numero-del-alma',
    numerology: '/numerologia',
  },
} as const satisfies Record<NumerologyLocale, Record<string, string>>
export type NumerologyPageId = keyof (typeof PATHS)['en']

/** 某语言下数字命理页面的路径（不含语言前缀） */
export function numerologyPath(id: NumerologyPageId, locale: NumerologyLocale): string {
  return PATHS[locale][id]
}

/** 路径（不含语言前缀）在该语言下对应的数字命理页面 */
export function numerologyPageOfPath(path: string, locale: NumerologyLocale) {
  return (Object.keys(PATHS[locale]) as NumerologyPageId[]).find((id) => PATHS[locale][id] === path)
}

/** 某语言下数字页的路径，如 `/numero-de-vida/7` */
export function localizedLifePathPath(value: number, locale: NumerologyLocale): string {
  return `${PATHS[locale]['life-path']}/${value}`
}

export function lifePathPath(value: number): string {
  return `/life-path-number/${value}`
}

/** Life Path Number 计算器（主工具页，迁移前在西方站首页；openspec separate-landing-homepage design.md D1） */
export const LIFE_PATH_TOOL_PATH = '/life-path-number'

/** 内容集合中的 slug → 页面路径；计算器长文 `life-path-number` 属于 Life Path 工具页 */
export function numerologyContentPath(slug: string, locale: NumerologyLocale = 'en'): string {
  const number = /^life-path-(\d+)$/.exec(slug)?.[1]
  if (number) return localizedLifePathPath(Number(number), locale)
  if (slug === 'life-path-number') return PATHS[locale]['life-path']
  if (slug in PATHS[locale]) return PATHS[locale][slug as NumerologyPageId]
  return `/${slug}`
}

/** 四个工具内页：路径、页头导航名（省略则不进导航）、Title 与 description */
export const NUMEROLOGY_TOOLS = {
  'numerology-calculator': {
    path: '/numerology-calculator',
    nav: 'Numerology Calculator',
    title: 'Free Numerology Calculator: Life Path & More',
    description:
      'Free numerology calculator, no sign-up: your birth date gives life path, birthday and personal year; add your name for expression, soul urge and personality.',
  },
  'numerology-chart': {
    path: '/numerology-chart',
    nav: undefined,
    title: 'Numerology Chart: See Which Digits Fill Your Birth Grid',
    description:
      'Map the digits of your birth date, and optionally your name, onto the 3×3 numerology chart to see repeated and missing numbers alongside your life path.',
  },
  'name-numerology': {
    path: '/name-numerology',
    nav: undefined,
    title: 'Free Name Numerology Calculator (Expression)',
    og: 'Free Name Numerology Calculator',
    description:
      'Free name numerology calculator, no sign-up: turn the letters of your name into expression, soul urge and personality numbers, with accents and the Y rule.',
  },
  'life-path-compatibility': {
    path: '/life-path-compatibility',
    nav: 'Compatibility',
    title: 'Numerology Compatibility Calculator for Couples',
    og: 'Free Numerology Compatibility',
    description:
      'Free numerology compatibility calculator for couples, no sign-up: enter two birth dates to see both life path numbers, each step and the compatibility level.',
  },
} as const satisfies Record<
  string,
  {
    path: string
    nav: string | undefined
    title: string
    description: string
    /** 分享图短标题（SeoPage.ogTitle）：Title 冒号前的部分放不下「Free」时另给 */
    og?: string
  }
>
export type NumerologyToolId = keyof typeof NUMEROLOGY_TOOLS

/** 西班牙语工具内页的导航名（关键词地图 es，使用者 2026-11-20 确认）；没有导航名的页面不进页头导航 */
const NAV_ES: Partial<Record<NumerologyToolId | 'life-path', string>> = {
  'life-path': 'Número de vida',
  'numerology-calculator': 'Calculadora de numerología',
  'life-path-compatibility': 'Compatibilidad numerológica',
}

// 新语言工具内页的 Title 与 description（关键词地图 es）：客户端构建中移出首页脚本、按语言加载（localeText，决策 11）
const TOOL_SEO: Readonly<
  Record<
    NumerologyToolId,
    // [Title, description, 分享图短标题（可选，见 NUMEROLOGY_TOOLS 的 og）]
    Readonly<Partial<Record<NumerologyLocale, readonly [string, string, string?]>>>
  >
> = localeText({
  'numerology-calculator': {
    es: [
      'Calculadora de numerología gratis y completa',
      'Calculadora de numerología gratis y sin registro: tu fecha da número de vida, día de nacimiento y año personal; tu nombre, destino, alma y personalidad.',
      'Calculadora de numerología gratis',
    ],
  },
  'numerology-chart': {
    es: [
      'Carta numerológica pitagórica gratis',
      'Ubica los dígitos de tu fecha de nacimiento, y si quieres de tu nombre, en la cuadrícula pitagórica 3×3 para ver qué números se repiten y cuáles faltan.',
    ],
  },
  'name-numerology': {
    es: [
      'Calculadora de numerología del nombre gratis',
      'Numerología del nombre gratis y sin registro: convierte tu nombre y apellidos en número del destino, del alma y de la personalidad, con ñ y tildes.',
      'Numerología del nombre gratis',
    ],
  },
  'life-path-compatibility': {
    es: [
      'Compatibilidad numerológica de pareja gratis',
      'Compatibilidad numerológica de pareja gratis y sin registro: con dos fechas de nacimiento ves cada número de vida, el cálculo y el nivel de afinidad.',
      'Numerología de pareja gratis',
    ],
  },
})

/** 某语言的工具内页条目（路径、导航名、Title、description） */
export function numerologyTool(
  id: NumerologyToolId,
  locale: NumerologyLocale,
): {
  path: string
  nav: string | undefined
  title: string
  description: string
  og?: string | undefined
} {
  if (locale === 'en') return NUMEROLOGY_TOOLS[id]
  const path = PATHS[locale][id]
  const [title, description, og] = TOOL_SEO[id][locale] ?? [path, '']
  return { path, nav: NAV_ES[id], title, description, og }
}

/** 页面在各语言的路径（注册表 paths，互为 hreflang） */
const pathsOf = (id: NumerologyPageId) => ({ en: PATHS.en[id], es: PATHS.es[id] })

/** 入门页的主词（titleMain：面包屑与内链锚文本，design 决策 7）；不进页头导航 */
export const NUMEROLOGY_INTRO_MAIN: Readonly<Record<NumerologyLocale, string>> = {
  en: 'What is numerology',
  es: 'Qué es la numerología',
}

/**
 * 入门页「相关」区块列出的 7 个计算器页，再加 personal year 计算器与 angel numbers 枢纽
 * （同属数字命理，入门页是它们在站内的主要入口）；SeoPage related，锚文本取各页 titleMain
 */
const INTRO_RELATED: readonly NumerologyPageId[] = [
  'life-path',
  'numerology-calculator',
  'name-numerology',
  'numerology-chart',
  'life-path-compatibility',
  'destiny-number',
  'soul-urge-number',
]
const introRelated = (locale: NumerologyLocale) => [
  ...INTRO_RELATED.map((id) => numerologyPath(id, locale)),
  PERSONAL_YEAR_PATHS[locale],
  ANGEL_HUB_PATHS[locale],
]

/**
 * 工具注册表条目：Life Path 工具页与工具内页、12 个数字页与两个枢纽页。没有导航名的条目只用于预渲染与站点地图，
 * toolsForLocale 会跳过它们（页头导航对齐原型：Life Path / Numerology Calculator / Compatibility）。
 */
export const NUMEROLOGY_ROUTES: readonly ToolRoute[] = [
  {
    id: 'life-path',
    site: 'west',
    paths: pathsOf('life-path'),
    titles: { en: 'Life Path', es: NAV_ES['life-path'] },
  },
  ...(Object.keys(NUMEROLOGY_TOOLS) as NumerologyToolId[]).map((id) => ({
    id,
    site: 'west' as const,
    paths: pathsOf(id),
    titles: { en: NUMEROLOGY_TOOLS[id].nav, es: NAV_ES[id] },
  })),
  ...LIFE_PATH_NUMBERS.map((value) => ({
    id: `life-path-${value}`,
    site: 'west' as const,
    paths: { en: lifePathPath(value), es: localizedLifePathPath(value, 'es') },
    titles: {},
  })),
  ...(['soul-urge-number', 'destiny-number'] as const).map((id) => ({
    id,
    site: 'west' as const,
    paths: pathsOf(id),
    titles: {},
  })),
  // 入门页：父页为首页，titles 只作主词（nav: false 不进页头导航）；Title 与 Description 来自正文 frontmatter
  {
    id: 'numerology',
    site: 'west',
    nav: false,
    paths: pathsOf('numerology'),
    titles: NUMEROLOGY_INTRO_MAIN,
  },
]

interface NumerologyContent {
  readonly slug: string
  readonly locale: string
  readonly title: string
  readonly description: string
  /** frontmatter 的 updated，作站点地图 lastmod */
  readonly updated?: string
}

/**
 * 站点地图与 OG 图片用的页面清单：Life Path 工具页（长文 frontmatter）、四个工具内页、12 个数字页、两个枢纽页与入门页。
 * 入门页声明 related（7 个计算器页与 personal year、angel numbers），由内链区块渲染为「相关」卡片。
 */
export function numerologySeoPages(content: readonly NumerologyContent[]) {
  return [
    ...NUMEROLOGY_LOCALES.flatMap((locale) =>
      (Object.keys(NUMEROLOGY_TOOLS) as NumerologyToolId[]).map((id) => {
        const { path, title, description, og } = numerologyTool(id, locale)
        return { path, title, description, locale, ...(og && { ogTitle: og }) }
      }),
    ),
    ...content.flatMap((page) =>
      isNumerologyLocale(page.locale)
        ? [
            {
              path: numerologyContentPath(page.slug, page.locale),
              title: page.title,
              lastmod: page.updated,
              description: page.description,
              locale: page.locale,
              ...(page.slug === 'numerology' && { related: introRelated(page.locale) }),
            },
          ]
        : [],
    ),
  ]
}
