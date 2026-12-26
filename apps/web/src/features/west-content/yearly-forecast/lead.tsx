import { toolHref } from '../../tools/tool-href.ts'
import {
  YEARLY_FORECAST_PATHS,
  YEARLY_FORECAST_TITLES,
  YEARLY_FORECAST_YEAR,
  type YearlyForecastLocale,
} from './paths.ts'

/**
 * 正文末尾导流到本语言年度报告页的一段承接（openspec annual-report-2027 tasks 7.4，design 决策 7）：
 * personal year 计算器与 1–9 年份数页（en、es）、出生星盘、逆行日历与 12 个星座档案页（只有 en）。
 * 塔罗年度牌计算器（en、es）用两段：结果下方与 The Lovers 一节末尾。
 * 只加这一段和一个正文链接，不动这些页面的标题、地址与正文结构。
 * 锚文本取年度报告页的主词（`YEARLY_FORECAST_TITLES`，与页脚、「全部工具」同一写法）；
 * 每句只说免费区实际给出的内容：出生日期得个人年数与十二个个人月数，补出生时间和地点才有行运落宫。
 */
export type YearlyLeadSource =
  | 'personal-year'
  | 'personal-year-number'
  | 'birth-chart'
  | 'retrograde-calendar'
  | 'zodiac-sign'
  | 'tarot-year-card'
  | 'tarot-year-lovers'

const LEADS: Readonly<
  Record<YearlyForecastLocale, Readonly<Partial<Record<YearlyLeadSource, string>>>>
> = {
  en: {
    'personal-year':
      'A personal year number gives the theme of one year. For {year}, see yours alongside your twelve personal month numbers, plus the planets crossing your chart if you add your birth time and place:',
    'personal-year-number':
      'Not sure which number {year} is for you? Enter your date of birth to calculate your {year} personal year and, with your birth time and place, see the major planets crossing your chart:',
    'birth-chart':
      'A birth chart stays the same for life, while transits change every year. To see which houses of your chart Jupiter, Saturn and the outer planets cross in {year}, open your yearly forecast:',
    'retrograde-calendar':
      'This calendar lists the same dates for everyone. To see which houses of your own chart the {year} Mercury retrogrades fall in, enter your birth date, time and place in the yearly forecast:',
    'zodiac-sign':
      'Your Sun sign is only one part of your chart. To see your {year} personal year from your date of birth, plus planetary transits with your birth time and place, open the yearly forecast:',
    'tarot-year-card':
      'A year card gives you one theme for all twelve months. For a month-by-month look at {year}, plus the planets crossing your chart if you add your birth time and place, open your yearly forecast:',
    'tarot-year-lovers':
      'Weighing a big decision in {year}? Your birth date is all you need to see the theme of each month:',
  },
  es: {
    'personal-year':
      'El año personal marca el tema de cada año. Para {year}, consulta el tuyo junto con los números de tus doce meses personales y, si añades tu hora y lugar de nacimiento, los planetas que recorren tu carta natal:',
    'personal-year-number':
      '¿No sabes qué número te toca en {year}? El pronóstico anual calcula tu año personal {year} con tu fecha de nacimiento y, con tu hora y lugar de nacimiento, muestra los principales tránsitos planetarios del año:',
    'tarot-year-card':
      'El arcano resume tu año en una imagen. Para ver {year} mes a mes y, si añades tu hora y lugar de nacimiento, los planetas que recorren tu carta natal, abre tu pronóstico anual:',
    'tarot-year-lovers':
      '¿Tienes una decisión pendiente en {year}? Con tu fecha de nacimiento puedes ver qué tema acompaña a cada mes:',
  },
}

export function YearlyForecastLead({
  from,
  locale,
}: {
  from: YearlyLeadSource
  locale: YearlyForecastLocale
}) {
  const lead = LEADS[locale][from]
  if (!lead) return null
  return (
    <p data-yearly-lead={from} className="m-0 max-w-180 text-body text-ink-muted">
      {lead.replaceAll('{year}', String(YEARLY_FORECAST_YEAR))}{' '}
      <a
        href={toolHref(YEARLY_FORECAST_PATHS[locale], locale)}
        data-tool="yearly-forecast"
        data-annual-entry="inline_cta"
        className="text-brand-ink underline underline-offset-4 hover:decoration-2"
      >
        {YEARLY_FORECAST_TITLES[locale]}
        <span aria-hidden="true">&nbsp;→</span>
      </a>
    </p>
  )
}
