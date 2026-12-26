import type { TarotYearLocale } from './paths.ts'

/**
 * 塔罗年度牌计算器的界面文字（设计稿 docs/design/prototypes/tarot-year-card），随按需加载的页面模块下发，不进 messages。
 * 月份名、字段名与 personal year 计算器相同的沿用那边的文案；22 张牌的解读与正文在 content/tarot-year/<locale>/index.mdx。
 * es 按西语写法另写，不逐字对应 en。
 */
export interface TarotYearCopy {
  readonly dateLegend: string
  readonly dayPlaceholder: string
  readonly dateError: string
  readonly yearLegend: string
  readonly yearHint: string
  readonly privacyHint: string
  readonly calculate: string
  readonly resultLine: (year: number, card: number) => string
  readonly cardsTitle: string
  readonly cardsLabel: string
  readonly previous: string
  readonly next: string
  readonly backToMine: string
}

const EN: TarotYearCopy = {
  dateLegend: 'Birth month and day',
  dayPlaceholder: '15',
  dateError: 'Choose a month and enter a valid day, such as July 15.',
  yearLegend: 'Year to check',
  yearHint: 'Choose any year from 1900 to 2100.',
  privacyHint: 'Calculated on your device. No sign-up needed.',
  calculate: 'Find my card',
  resultLine: (year, card) => `${year} · Card ${card}`,
  cardsTitle: 'Browse all 22 year cards',
  cardsLabel: 'Choose a card',
  previous: 'Previous',
  next: 'Next',
  backToMine: 'Back to my card',
}

const ES: TarotYearCopy = {
  dateLegend: 'Mes y día de nacimiento',
  dayPlaceholder: '15',
  dateError: 'Elige un mes y escribe un día válido, por ejemplo, 15 de julio.',
  yearLegend: 'Año que quieres consultar',
  yearHint: 'Puedes elegir cualquier año entre 1900 y 2100.',
  privacyHint: 'El cálculo se hace en tu dispositivo, sin registro.',
  calculate: 'Calcular mi arcano',
  resultLine: (year, card) => `${year} · Arcano ${card}`,
  cardsTitle: 'Consulta los 22 arcanos del año',
  cardsLabel: 'Elegir un arcano',
  previous: 'Anterior',
  next: 'Siguiente',
  backToMine: 'Volver a mi arcano',
}

export const TAROT_YEAR_COPY: Readonly<Record<TarotYearLocale, TarotYearCopy>> = { en: EN, es: ES }
