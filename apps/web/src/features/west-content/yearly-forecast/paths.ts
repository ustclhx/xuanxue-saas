import type { RegisteredToolRoute } from '../../tools/registry.ts'
import type { WestContentRoute } from '../routes.ts'

/**
 * 西方站年度报告页的地址（annual-report-2027 design 决策 7，specs/numerology-pages「西方站年度报告页」）：
 * 常青地址 en `/yearly-forecast`、es `/es/pronostico-anual`，标题与正文聚焦报告年份，换年只改年份与文案。
 * 只放字面量：西方内容路由映射、注册表、站点地图与预渲染都从这里读取，本文件随入口包加载，不得引用运行时模块。
 */
export const YEARLY_FORECAST_YEAR = 2027

export const YEARLY_FORECAST_LOCALES = ['en', 'es'] as const
export type YearlyForecastLocale = (typeof YEARLY_FORECAST_LOCALES)[number]

export function isYearlyForecastLocale(locale: string): locale is YearlyForecastLocale {
  return (YEARLY_FORECAST_LOCALES as readonly string[]).includes(locale)
}

export const YEARLY_FORECAST_PATHS = {
  en: '/yearly-forecast',
  es: '/pronostico-anual',
} as const satisfies Record<YearlyForecastLocale, `/${string}`>

/** 页头、面包屑与内链区块使用的主词（与各语言 copy 的 crumb 一致） */
export const YEARLY_FORECAST_TITLES: Readonly<Record<YearlyForecastLocale, string>> = {
  en: '2027 Astrology Predictions',
  es: 'Horóscopo 2027',
}

export const YEARLY_FORECAST_CONTENT_ROUTES: readonly WestContentRoute[] =
  YEARLY_FORECAST_LOCALES.map((locale) => ({
    locale,
    path: YEARLY_FORECAST_PATHS[locale],
    collection: 'yearly-forecast' as const,
    id: String(YEARLY_FORECAST_YEAR),
  }))

/**
 * 注册表条目：「全部工具」numerology 组（免费区以个人年与个人月为主），「2027」小标到 2027-02-28。
 * 不进页头下拉（页头只列首页精选；西方站季节位不让位，下拉照旧），入口是首页年度色带、页脚与「全部工具」；预渲染、站点地图、hreflang 与 llms.txt 照常。
 * 描述两种语言都只有一句，不用 localeText 拆包（同 natal-chart 条目）。
 */
export const YEARLY_FORECAST_TOOL_ROUTES: readonly RegisteredToolRoute[] = [
  {
    id: 'yearly-forecast',
    site: 'west',
    nav: false,
    directoryGroup: 'numerology',
    freeLabel: 'free_calculate',
    badge: { kind: 'year', label: '2027', until: '2027-02-28' },
    paths: { ...YEARLY_FORECAST_PATHS },
    titles: { ...YEARLY_FORECAST_TITLES },
    descriptions: {
      en: 'Your 2027 personal year number and a month-by-month rhythm from your birthday; add your birth time and place for the year’s key transits and Mercury retrograde dates.',
      es: 'Tu año personal 2027 y el ritmo de cada mes a partir de tu fecha de nacimiento; con hora y lugar, los tránsitos clave del año y las fechas de Mercurio retrógrado.',
    },
  },
]
