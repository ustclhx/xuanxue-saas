import type { RegisteredToolRoute } from '../../tools/registry.ts'
import type { WestContentRoute } from '../routes.ts'

/**
 * 塔罗年度牌计算器的地址：en `/tarot-year-card-calculator`、es `/es/calculadora-arcano-del-ano`（es 另写，不由 en 翻译）。
 * 只有这两页：22 张牌都在页内切换，不给每张牌建地址。
 * 只放字面量：西方内容路由映射、注册表、站点地图与预渲染都从这里读取，本文件随入口包加载，不得引用运行时模块。
 */
export const TAROT_YEAR_LOCALES = ['en', 'es'] as const
export type TarotYearLocale = (typeof TAROT_YEAR_LOCALES)[number]

export function isTarotYearLocale(locale: string): locale is TarotYearLocale {
  return (TAROT_YEAR_LOCALES as readonly string[]).includes(locale)
}

export const TAROT_YEAR_PATHS = {
  en: '/tarot-year-card-calculator',
  es: '/calculadora-arcano-del-ano',
} as const satisfies Record<TarotYearLocale, `/${string}`>

export const TAROT_YEAR_CONTENT_ROUTES: readonly WestContentRoute[] = TAROT_YEAR_LOCALES.map(
  (locale) => ({
    locale,
    path: TAROT_YEAR_PATHS[locale],
    collection: 'tarot-year' as const,
    id: 'index',
  }),
)

/**
 * 注册表条目：「全部工具」塔罗分组，构建期预渲染，不查数据库。不进页头下拉（`nav: false`，由 directory.ts 的名单
 * 补进「全部工具」）：其他页面的页头不因新页而变。描述只有一句，不用 localeText 拆包（同 yearly-forecast 条目）。
 */
export const TAROT_YEAR_TOOL_ROUTES: readonly RegisteredToolRoute[] = [
  {
    id: 'tarot-year-card',
    site: 'west',
    nav: false,
    directoryGroup: 'tarot',
    freeLabel: 'free_calculate',
    badge: { kind: 'new', until: '2027-02-24' },
    paths: { ...TAROT_YEAR_PATHS },
    titles: { en: 'Tarot Year Card Calculator', es: 'Calculadora del arcano del año' },
    descriptions: {
      en: 'Find the Major Arcana card for your year from your birth month and day.',
      es: 'Descubre qué arcano mayor te toca este año con tu día y mes de nacimiento.',
    },
  },
]
