import { describe, expect, it } from 'vitest'
import {
  type AnnualTextData,
  annualTextIssues,
  candidateWordIssues,
  elementBalanceIssues,
  mainHiddenStemIssues,
  monthBranchTenGodIssues,
} from './annual-text.ts'
import { ANNUAL_EAST_DATA_VERSION_2, readingDefinition, readingMessages } from './catalog.ts'

// annual-report-2027 r2 示例复核汇总的机械检查（评测与生成后 warn 日志共用）；用例取自 r2 的真实句子

const birth = {
  calendar: 'solar',
  year: 1990,
  month: 5,
  day: 15,
  time: { hour: 10, minute: 30 },
  gender: 'male',
  location: { city: 'taipei' },
}

const dataOf = (locale: string, promptVersion?: string) => {
  const definition = readingDefinition('annual-east', locale, { promptVersion })
  if (!definition) throw new Error(`annual-east ${locale} ${promptVersion} missing`)
  const recomputed = definition.recompute(birth, new Date())
  return {
    definition,
    recomputed,
    data: recomputed.result as unknown as AnnualTextData & {
      strength: { aboveAverage?: string[]; belowAverage?: string[] }
      months: { months: { branchMainTenGod?: string }[] }
    },
  }
}

const TITLE = { 'zh-Hant': '十二個月逐月', en: 'Month by Month' } as const

/** 逐月章：十二个小节，第 index 节写入 body(index) */
function monthsSection(locale: 'zh-Hant' | 'en', body: (index: number) => string) {
  const { data } = dataOf(locale)
  const parts = data.months.months.map((_, i) => `### 小节${i}\n\n${body(i)}`)
  return `## ${TITLE[locale]}\n\n${parts.join('\n\n')}\n\n## 行動建議\n\n收尾。`
}

describe('逐月地支本气十神', () => {
  it('漏写的小节报出（en-a 4 月辰的本气十神 Indirect Resource）；写出名称即通过', () => {
    const { data } = dataOf('en')
    const text = monthsSection('en', (i) =>
      i === 2
        ? 'The branch Chen 辰 is unfavorable Earth.'
        : 'A Friend, a Rob Wealth, a Direct Officer, an Indirect Resource, an Eating God, a Hurting Officer, a Direct Wealth, an Indirect Wealth, Seven Killings and a Direct Resource.',
    )
    expect(monthBranchTenGodIssues(text, 'en', TITLE.en, data.months.months)).toEqual([
      { index: 2, expected: 'Indirect Resource' },
    ])
  })

  it('中文按名称（含繁简两体）判断', () => {
    const { data } = dataOf('zh-Hant')
    const text = monthsSection(
      'zh-Hant',
      () => '本月天干正官，地支本氣比肩劫財食神傷官偏財正財七殺偏印正印都可能出現。',
    )
    expect(monthBranchTenGodIssues(text, 'zh-Hant', TITLE['zh-Hant'], data.months.months)).toEqual(
      [],
    )
  })
})

describe('en：main hidden stem 只指本气', () => {
  const { data } = dataOf('en')
  const annual = data.annual.years[0]?.branch ?? ''
  const check = (text: string) => mainHiddenStemIssues(text, TITLE.en, data.months.months, annual)

  it('把多个干都叫 main、把未中乙木叫 main 都报出（en-a 1 月、en-b 总论）', () => {
    expect(
      check(
        'whose main hidden stems are Ji 己 (Direct Resource), Gui 癸 (Hurting Officer) and Xin 辛 (Rob Wealth).',
      ).map((i) => i.kind),
    ).toEqual(['plural'])
    expect(
      check("the Direct Wealth main hidden stem in the year's Wei branch, also Yi 乙."),
    ).toEqual([expect.objectContaining({ kind: 'position', found: '乙', expected: ['己'] })])
  })

  it('正确写法不误报：地支在前或在后、Wu 午 不当天干、Hua Ji 不当天干、流年地支按「annual branch」', () => {
    const ok = [
      "The branch Wu 午's main hidden stem Ding 丁 is a Direct Officer.",
      'The Direct Resource main hidden stem of Wei 未, Ji 己, is not favorable.',
      'a Xu 戌 branch of unfavorable Earth whose main hidden stem Wu 戊 is an Indirect Resource.',
      "The annual branch's main hidden stem Ji 己 is a Direct Resource, and August (Wu Shen) is a careful month.",
      'The You 酉 branch carries a Rob Wealth as its main hidden stem, and the Zi Wei chart places Hua Ji in the Friends Palace.',
      // 后接地支的是大运、流月的干支，不是藏干（v2 自测第 1 轮的误报）
      'The main hidden stem of the Yi You branch is Rob Wealth too.',
      "The year branch's main hidden stem is a Direct Resource, May (Yi Si) leans on Fire.",
    ]
    for (const line of ok) expect(check(line), line).toEqual([])
  })

  it('地支写在 main hidden stem 与拼音天干之间时按该地支核对（PR #409 审查：巳的本气丙不当作流年未）', () => {
    expect(check('The main hidden stem of Si is Bing.')).toEqual([])
    expect(check('The main hidden stem of Si is Ji.')).toEqual([
      expect.objectContaining({ kind: 'position', found: '己', expected: ['丙'] }),
    ])
  })

  it('括号里的干就是所说的本气：写错报出，写对不报（PR #409 审查）', () => {
    expect(check('The Wei 未 branch has a main hidden stem (Yi 乙) of Direct Wealth.')).toEqual([
      expect.objectContaining({ kind: 'position', found: '乙', expected: ['己'] }),
    ])
    expect(check('The Wei 未 branch has a main hidden stem (Ji 己) of Direct Resource.')).toEqual(
      [],
    )
  })
})

describe('zh：五行偏旺偏弱', () => {
  const elements = dataOf('zh-Hant').data.strength.elements

  it('本命比例说错报出（hant-b「土金偏旺」、hans-b「水火比例较轻」，土 13.5%、火 25.9%）', () => {
    expect(elementBalanceIssues('本命土金偏旺，宜多休息。', 'zh-Hant', elements)).toEqual([
      { text: '土金偏旺', claim: 'high', elements: ['earth'] },
    ])
    expect(
      elementBalanceIssues('命局金土偏多、水火比例较轻。', 'zh-Hans', elements).map(
        (i) => i.elements,
      ),
    ).toEqual([['earth'], ['fire']])
  })

  it('说流月干支的五行不算（hant-a「8月（戊申月）與9月（己酉月）土金偏旺」）；与数据一致不报', () => {
    expect(
      elementBalanceIssues(
        '從流月節奏看，8月（戊申月）與9月（己酉月）土金偏旺、屬忌神。',
        'zh-Hant',
        elements,
      ),
    ).toEqual([])
    expect(elementBalanceIssues('五行上火與金較高、水與木偏少。', 'zh-Hant', elements)).toEqual([])
    // 说月份、年份或条件时不算本命比例（v2 自测第 1 轮的误报）
    for (const line of [
      '謹慎月則多落在土金偏旺、且與本命關係較緊的時段。',
      '飲食方面，土金偏旺的年份宜清淡。',
      '喜用在水、木、火，土與金偏多時反而容易施展不開。',
      '喜用五行為水、木、火，土、金偏旺宜少一點。',
    ])
      expect(elementBalanceIssues(line, 'zh-Hant', elements), line).toEqual([])
    expect(elementBalanceIssues('本命土金偏旺。', 'ja', elements)).toEqual([])
  })
})

describe('正文不写「候选 / candidate」', () => {
  it('各语言的标记说法都报出', () => {
    expect(
      candidateWordIssues('August is a careful-month candidate: both stem', 'en'),
    ).toHaveLength(1)
    expect(candidateWordIssues('3月是順暢月候選。', 'zh-Hant')).toHaveLength(1)
    expect(candidateWordIssues('追い風の月の候補です。', 'ja')).toHaveLength(1)
    expect(candidateWordIssues('순조로운 달 후보입니다.', 'ko')).toHaveLength(1)
    expect(candidateWordIssues('Smooth months: February (Ren Yin)', 'en')).toEqual([])
  })

  it('汇总函数按语言分派（main hidden stem 只查英文）', () => {
    const { data } = dataOf('zh-Hant')
    const found = annualTextIssues(
      '順暢月候選。main hidden stems are Ji 己, Gui 癸.',
      'zh-Hant',
      TITLE['zh-Hant'],
      data,
    )
    expect(found.candidateWord).toHaveLength(1)
    expect(found.mainHiddenStem).toEqual([])
  })
})

describe('annual-east v2 数据档与提示词', () => {
  it('代码默认仍为 v1（数据不变）；v2 经版本号取得，数据另带本气十神与五行高低', () => {
    for (const locale of ['zh-Hant', 'zh-Hans', 'ko', 'ja', 'en'] as const) {
      const v1 = dataOf(locale)
      expect(v1.definition.prompt.version).toBe('annual-east.v1')
      expect('aboveAverage' in v1.data.strength).toBe(false)
      expect('branchMainTenGod' in (v1.data.months.months[0] ?? {})).toBe(false)
      const v2 = dataOf(locale, 'annual-east.v2')
      expect(v2.definition.prompt.version).toBe('annual-east.v2')
      expect(v2.recomputed.engineVersion).toContain(`+${ANNUAL_EAST_DATA_VERSION_2}`)
      // 样例命盘：金 55.9%、火 25.9% 高于平均，土 13.5%、木 3.5%、水 1.2% 低于平均
      expect(v2.data.strength.aboveAverage).toEqual(['metal', 'fire'])
      expect(v2.data.strength.belowAverage).toEqual(['earth', 'wood', 'water'])
      // 辰月本气戊为偏印
      expect(v2.data.months.months[2]?.branchMainTenGod).toBe('pianYin')
    }
  }, 30_000)

  it('英文 v2 命盘：地支一行带本气十神，顺逆标记不写 candidate，另列五行高低', () => {
    const { definition, recomputed } = dataOf('en', 'annual-east.v2')
    const user = readingMessages(definition, recomputed)[1]?.text ?? ''
    expect(user).toContain('Ten God of its main hidden stem Indirect Resource')
    expect(user).toContain('Elements above an even share (over 20%)')
    expect(user).not.toMatch(/candidate/i)
    const v1 = dataOf('en')
    expect(readingMessages(v1.definition, v1.recomputed)[1]?.text).toContain(
      'smooth-month candidate',
    )
  })
})
