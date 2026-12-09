import { yearMonths } from '@xuanxue/bazi'
import { ANNUAL_REPORT_YEAR, EN_MONTH_NAMES, monthGanzhi, monthHeading } from '../annual-report.ts'

/**
 * 年度详批提示词里的写法示例，从报告年的流月数据取得（不在提示词里写死干支）：
 * `sample` 为第六个流月（index 5，交节在公历 7 月前后），`heading` 为它的英文三级标题，`last` 为落在次年 1 月的丑月，`year` 为流年干支。
 * 换年只改 ANNUAL_REPORT_YEAR，示例随之更新。
 */
const months = yearMonths(ANNUAL_REPORT_YEAR)
const monthAt = (index: number) => {
  const month = months[index]
  if (!month) throw new Error(`Missing month ${index}`)
  return month
}
const pick = (index: number) => {
  const month = monthAt(index)
  return {
    n: month.gregorianMonth,
    en: EN_MONTH_NAMES[month.gregorianMonth - 1],
    ...monthGanzhi(month.stem, month.branch),
  }
}

const STEM_KEYS = ['jia', 'yi', 'bing', 'ding', 'wu', 'ji', 'geng', 'xin', 'ren', 'gui']
const BRANCH_KEYS = [
  'zi',
  'chou',
  'yin',
  'mao',
  'chen',
  'si',
  'wu',
  'wei',
  'shen',
  'you',
  'xu',
  'hai',
]
const yearPillar = (year: number) =>
  monthGanzhi(
    STEM_KEYS[(((year - 4) % 10) + 10) % 10] as string,
    BRANCH_KEYS[(((year - 4) % 12) + 12) % 12] as string,
  )

export const ANNUAL_EXAMPLES = {
  sample: pick(5),
  heading: monthHeading('en', monthAt(5), 5),
  last: pick(11),
  year: yearPillar(ANNUAL_REPORT_YEAR),
} as const
