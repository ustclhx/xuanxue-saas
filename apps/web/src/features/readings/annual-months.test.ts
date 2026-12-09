import { yearMonths } from '@xuanxue/bazi'
import { describe, expect, it } from 'vitest'
import { annualMonthIssues, annualMonthsPassed } from './annual-months.ts'
import { ANNUAL_REPORT_YEAR, monthHeading } from './annual-report.ts'
import { readingDefinition, readingMessages } from './catalog.ts'
import { guardReading } from './guard.ts'
import { EAST_RULES } from './prompts/east-rules.ts'

const LOCALES = ['zh-Hant', 'zh-Hans', 'ja', 'ko', 'en'] as const
const months = yearMonths(ANNUAL_REPORT_YEAR)

/** 逐月章合格、其余章节只有一句的报告；extra 写在逐月章末尾 */
function report(locale: string, extra = '', headings?: readonly string[]) {
  const definition = readingDefinition('annual-east', locale)
  if (!definition) throw new Error(`annual-east ${locale} missing`)
  const list = headings ?? months.map((m, i) => monthHeading(locale, m, i))
  return definition.prompt.sections
    .map((title, i) =>
      i === 5
        ? `## ${title}\n\n${list.map((h) => `### ${h}\n\n…`).join('\n\n')}\n\n${extra}`
        : `## ${title}\n\n…`,
    )
    .join('\n\n')
}
const sectionTitle = (locale: string) =>
  readingDefinition('annual-east', locale)?.prompt.sections[5] ?? ''
const check = (locale: string, extra: string, headings?: readonly string[]) =>
  annualMonthIssues(report(locale, extra, headings), locale, sectionTitle(locale))
const passes = (locale: string, extra: string) => annualMonthsPassed(check(locale, extra))

describe('年度详批的月份检查（结算前验收与评测共用）', () => {
  it('五种语言的逐月章：十二节按序照抄标题即通过；少一节、颠倒、改标题都不通过', () => {
    for (const locale of LOCALES) {
      const headings = months.map((m, i) => monthHeading(locale, m, i))
      expect(annualMonthsPassed(check(locale, '')), locale).toBe(true)
      expect(check(locale, '', headings.slice(0, 11)).headings.count).toBe(11)
      const swapped = [headings[1], headings[0], ...headings.slice(2)] as string[]
      expect(check(locale, '', swapped).headings.mismatched).toHaveLength(2)
      const renamed = [headings[0], headings[0], ...headings.slice(2)] as string[]
      expect(annualMonthsPassed(check(locale, '', renamed))).toBe(false)
    }
  })

  // 2027：7 月交小暑后为丁未月，8 月交立秋后为戊申月；示例命盘的本命月柱为辛巳
  it.each([
    ['zh-Hant', '7月是戊申月，宜放慢。'],
    ['zh-Hant', '7月（戊申月）宜放慢。'],
    ['zh-Hant', '戊申月（7月）宜放慢。'],
    ['zh-Hant', '甲子月較順。'],
    ['zh-Hans', '7月为戊申月，宜放慢。'],
    ['ja', '7月は戊申月です。'],
    ['ja', '7月（戊申月）は慎重に。'],
    ['ko', '7월은 무신월입니다.'],
    ['ko', '7월(무신(戊申)월)은 신중하게.'],
    ['en', 'July is the Wu Shen month.'],
    ['en', 'July (Wu Shen) calls for care.'],
  ])('%s 漏检用例不通过：%s', (locale, extra) => {
    expect(passes(locale, extra)).toBe(false)
  })

  it.each([
    ['zh-Hant', '7月（丁未月）宜放慢。丁未月（7月）也適合整理。'],
    ['zh-Hant', '8月（丁未月末，至立秋才轉入戊申月）節奏轉快。'],
    ['zh-Hant', '本命生於辛巳月，月柱辛巳。'],
    ['zh-Hant', '回顧2026年7月（乙未月）的經驗。'],
    ['zh-Hant', '次年1月（癸丑月）收尾；12月（壬子月）休整。'],
    ['zh-Hant', '17月不是月份，12月（壬子月）才是。'],
    ['zh-Hans', '8月（丁未月末，至立秋才转入戊申月）节奏转快。本命生于辛巳月。'],
    ['ja', '8月（丁未月の終わりまで）は準備を。辛巳月生まれの命式です。'],
    ['ko', '8월(정미월 말, 입추 전)은 준비를. 신사월에 태어난 명식입니다.'],
    [
      'en',
      'August (late Ding Wei month, until Li Qiu) is for preparing. You were born in the Xin Si month.',
    ],
    ['en', 'July (Ding Wei) suits review.'],
  ])('%s 不误判：%s', (locale, extra) => {
    expect(check(locale, extra)).toMatchObject({ pairs: [], unknown: [] })
  })

  it('生成后兜底不改写月份（宁可只报不改）', () => {
    const text = report('zh-Hant', '7月是戊申月。8月（丁未月末，至立秋才轉入戊申月）。')
    const guarded = guardReading(text, {
      locale: 'zh-Hant',
      promptVersion: 'annual-east.v1',
      years: [],
    })
    expect(guarded.text).toBe(text)
  })
})

describe('年度详批的提示词与复算', () => {
  const birth = {
    calendar: 'solar',
    year: 1990,
    month: 5,
    day: 15,
    time: { hour: 10, minute: 30 },
    gender: 'male',
    location: { city: 'taipei' },
  }
  const RULES = {
    'zh-Hant': EAST_RULES.ZH_HANT,
    'zh-Hans': EAST_RULES.ZH_HANS,
    ja: EAST_RULES.JA,
    ko: EAST_RULES.KO,
    en: EAST_RULES.EN,
  } as const

  it('五种语言：第六章为逐月章，合规与字形规则逐字引用八字公共片段，示例取自报告年数据', () => {
    const july = months[5] as (typeof months)[number]
    for (const locale of LOCALES) {
      const definition = readingDefinition('annual-east', locale)
      if (!definition) throw new Error(`annual-east ${locale} missing`)
      expect(definition.prompt.sections).toHaveLength(7)
      expect(monthHeading(locale, july, 5)).toBeTruthy()
      for (const line of Object.values(RULES[locale]))
        expect(definition.prompt.system, `${locale}: ${line.slice(0, 20)}`).toContain(line)
      expect(definition.prompt.system).toContain(locale === 'en' ? 'Birth hour known' : 'hourKnown')
    }
  })

  it('不知道时辰时省略紫微块，英文命盘也不生成紫微字段；知道时辰时两者都有', () => {
    for (const locale of ['zh-Hant', 'en'] as const) {
      const definition = readingDefinition('annual-east', locale)
      if (!definition) throw new Error(`annual-east ${locale} missing`)
      const untimed = definition.recompute({ ...birth, time: null }, new Date())
      expect('ziwei' in untimed.result).toBe(false)
      const timed = definition.recompute(birth, new Date())
      expect('ziwei' in timed.result).toBe(true)
      if (locale === 'en') {
        const text = (r: typeof timed) => readingMessages(definition, r)[1]?.text ?? ''
        expect(text(untimed)).not.toContain('Zi Wei annual chart')
        expect(text(timed)).toContain('Zi Wei annual chart')
      }
    }
  })
})
