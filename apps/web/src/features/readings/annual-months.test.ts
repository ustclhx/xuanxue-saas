import { yearMonths } from '@xuanxue/bazi'
import { describe, expect, it } from 'vitest'
import {
  annualMonthPairs,
  annualMonthStructure,
  annualMonthStructurePassed,
  MIN_MONTH_BODY_CHARS,
} from './annual-months.ts'
import { ANNUAL_REPORT_YEAR, monthHeading } from './annual-report.ts'
import { readingDefinition, readingMessages } from './catalog.ts'
import { guardReading } from './guard.ts'
import { EAST_RULES } from './prompts/east-rules.ts'

const LOCALES = ['zh-Hant', 'zh-Hans', 'ja', 'ko', 'en'] as const
const months = yearMonths(ANNUAL_REPORT_YEAR)

const BODY: Record<string, string> = {
  'zh-Hant': '這個月的天干十神與地支本氣都屬喜用，宜把握節奏推進手上的計畫。',
  'zh-Hans': '这个月的天干十神与地支本气都属喜用，宜把握节奏推进手上的计划。',
  ja: '今月は天干の通変星も地支の本気も喜神にあたり、計画を前に進めやすい月です。',
  ko: '이달은 천간 십성과 지지 본기가 모두 희용이라 계획을 밀고 나가기 좋은 달입니다.',
  en: 'Both the month stem and the main hidden stem are favorable, so this is a good month to move plans forward.',
}

/** 逐月章合格、其余章节只有一句的报告；extra 写在逐月章末尾，bodies 覆盖每节正文 */
function report(
  locale: string,
  extra = '',
  headings?: readonly string[],
  body: (index: number) => string = () => BODY[locale] as string,
) {
  const definition = readingDefinition('annual-east', locale)
  if (!definition) throw new Error(`annual-east ${locale} missing`)
  const list = headings ?? months.map((m, i) => monthHeading(locale, m, i))
  return definition.prompt.sections
    .map((title, i) =>
      i === 5
        ? `## ${title}\n\n${list.map((h, j) => `### ${h}\n\n${body(j)}`).join('\n\n')}\n\n${extra}`
        : `## ${title}\n\n…`,
    )
    .join('\n\n')
}
const sectionTitle = (locale: string) =>
  readingDefinition('annual-east', locale)?.prompt.sections[5] ?? ''
const structure = (locale: string, text: string) =>
  annualMonthStructure(text, locale, sectionTitle(locale))
const pairs = (locale: string, extra: string) =>
  annualMonthPairs(report(locale, extra), locale, sectionTitle(locale))

describe('逐月结构（结算前验收）', () => {
  it('五种语言：十二节按序、标题逐字相同、每节有正文即通过；少一节、颠倒、改标题都不通过', () => {
    for (const locale of LOCALES) {
      const headings = months.map((m, i) => monthHeading(locale, m, i))
      expect(annualMonthStructurePassed(structure(locale, report(locale))), locale).toBe(true)
      expect(structure(locale, report(locale, '', headings.slice(0, 11))).count).toBe(11)
      const swapped = [headings[1], headings[0], ...headings.slice(2)] as string[]
      expect(structure(locale, report(locale, '', swapped)).mismatched).toHaveLength(2)
    }
  })

  it('标题另加旁注不通过（「7月 丁未月（實為戊申月）」）', () => {
    const headings = months.map((m, i) => monthHeading('zh-Hant', m, i))
    const noted = headings.map((h, i) => (i === 5 ? `${h}（實為戊申月）` : h))
    expect(annualMonthStructurePassed(structure('zh-Hant', report('zh-Hant', '', noted)))).toBe(
      false,
    )
  })

  it('十二节全无正文或某节过短（去掉空白少于下限）不通过', () => {
    const empty = report('zh-Hant', '', undefined, () => '')
    expect(structure('zh-Hant', empty).thin).toHaveLength(12)
    const short = report('zh-Hant', '', undefined, (i) =>
      i === 3 ? '宜放慢。' : (BODY['zh-Hant'] as string),
    )
    expect(structure('zh-Hant', short).thin).toEqual([{ index: 3, chars: 4 }])
    expect(MIN_MONTH_BODY_CHARS).toBeGreaterThan(4)
  })

  it('正文里的月份写法不影响结算：配错或本命语境都照常通过结构验收', () => {
    for (const extra of ['7月是戊申月。', '本命生於5月（辛巳月）。'])
      expect(annualMonthStructurePassed(structure('zh-Hant', report('zh-Hant', extra)))).toBe(true)
  })
})

describe('正文月份配对（评测与 warn 日志，不参与结算）', () => {
  // 2027：7 月交小暑后为丁未月，8 月交立秋后为戊申月，次年 1 月为癸丑月、报告年 1 月为辛丑月；示例命盘本命月柱辛巳
  it.each([
    ['zh-Hant', '7月是戊申月，宜放慢。', 'pair'],
    ['zh-Hant', '7月（戊申月）宜放慢。', 'pair'],
    ['zh-Hant', '7 月（戊申月）宜放慢。', 'pair'],
    ['zh-Hant', '戊申月（7月）宜放慢。', 'pair'],
    ['zh-Hant', '次年1月（辛丑月）收尾。', 'pair'],
    ['zh-Hant', '8月（立秋後仍是丁未月）宜放慢。', 'pair'],
    ['zh-Hant', '甲子月較順。', 'unknown'],
    ['zh-Hans', '7月为戊申月，宜放慢。', 'pair'],
    ['zh-Hans', '8月（立秋后仍是丁未月）。', 'pair'],
    ['ja', '7月は戊申月です。', 'pair'],
    ['ja', '7 月（戊申月）は慎重に。', 'pair'],
    ['ko', '7월은 무신월입니다.', 'pair'],
    ['ko', '7월(무신(戊申)월)은 신중하게.', 'pair'],
    ['ko', '7월(정미(戊申)월)은 신중하게.', 'gloss'],
    ['en', 'July is the Wu Shen month.', 'pair'],
    ['en', 'July (Wu Shen) calls for care.', 'pair'],
    ['en', 'July (Ding Wei 戊申) calls for care.', 'gloss'],
    ['en', 'January of the following year (Xin Chou) wraps up.', 'pair'],
  ])('%s 查出：%s', (locale, extra, kind) => {
    expect(pairs(locale, extra).map((issue) => issue.kind)).toContain(kind)
  })

  it.each([
    ['zh-Hant', '7月（丁未月）宜放慢。丁未月（7月）也適合整理。'],
    ['zh-Hant', '8月（丁未月末，至立秋才轉入戊申月）節奏轉快。'],
    ['zh-Hant', '8月（立秋前仍屬丁未月）先做準備。'],
    ['zh-Hant', '本命生於5月（辛巳月），月柱辛巳。'],
    ['zh-Hant', '回顧2026年7月（乙未月）的經驗。'],
    ['zh-Hant', '次年1月（癸丑月）收尾；12月（壬子月）休整。'],
    ['zh-Hant', '17月不是月份，12月（壬子月）才是。'],
    ['zh-Hans', '8月（丁未月末，至立秋才转入戊申月）节奏转快。本命生于5月（辛巳月）。'],
    ['ja', '8月（丁未月の終わりまで）は準備を。辛巳月生まれの命式です。'],
    ['ko', '8월(정미월 말, 입추 전)은 준비를. 5월(신사월)에 태어난 명식입니다.'],
    ['ko', '7월(정미(丁未)월)은 정리하기 좋습니다.'],
    [
      'en',
      'August (late Ding Wei month, until Li Qiu) is for preparing. You were born in May (Xin Si).',
    ],
    ['en', 'July (Ding Wei 丁未) suits review.'],
  ])('%s 不误报：%s', (locale, extra) => {
    expect(pairs(locale, extra)).toEqual([])
  })

  it('已知误报：说「某流月之前」的句子按交节前语境处理，配上下一个流月仍会报出（复核者看原文判断）', () => {
    expect(pairs('zh-Hant', '7月（戊申月之前先整理）。').map((issue) => issue.kind)).toEqual([
      'pair',
    ])
  })

  it('已知漏报：不带「次年」的 1 月两个丑月都接受（报告年与次年的 1 月无法从字面区分）', () => {
    expect(pairs('zh-Hant', '1月（辛丑月）回顧。')).toEqual([])
  })

  it('生成后兜底不改写月份', () => {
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
