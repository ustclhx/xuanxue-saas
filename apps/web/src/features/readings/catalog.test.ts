import { readFileSync } from 'node:fs'
import { computeChart, computeCompatibility } from '@xuanxue/bazi'
import { computeZiwei, ziweiHoroscope } from '@xuanxue/bazi/ziwei'
import { READING_KINDS } from '@xuanxue/db'
import { describe, expect, it } from 'vitest'
import {
  annualChartSummary,
  chartSummary,
  ensureHealthNotice,
  missingSections,
  READING_ANNUAL_YEARS,
  readingDefinition,
  readingEvalPassed,
  readingInputHash,
  readingMessages,
  withDisclaimer,
  ziweiAnnualSummary,
  ziweiSummary,
} from './catalog.ts'
import { checkCompliance } from './compliance.ts'

// tasks.md 2.1：服务端复算忽略篡改的命盘、章节齐全检查、提示词结构。
const NOW = new Date('2026-10-19T00:00:00Z')
const INPUT = {
  calendar: 'solar',
  year: 1990,
  month: 5,
  day: 17,
  time: { hour: 8, minute: 30 },
  gender: 'female',
  location: { city: 'taipei' },
} as const

const bazi = () => {
  const definition = readingDefinition('bazi-full')
  if (!definition) throw new Error('bazi-full missing')
  return definition
}

describe('详批注册表', () => {
  it('每种详批的报告语言；未知类型或不支持的语言返回 undefined', () => {
    expect(readingDefinition('bazi-full')?.locales).toEqual(['zh-Hant', 'zh-Hans', 'en', 'ja'])
    expect(readingDefinition('saju-full')?.locales).toEqual(['ko'])
    expect(readingDefinition('ziwei-full')?.locales).toEqual(['zh-Hant', 'zh-Hans', 'en', 'ja'])
    expect(readingDefinition('saju-compat')?.locales).toEqual(['ko'])
    expect(readingDefinition('numerology-full')?.locales).toEqual(['en', 'es'])
    expect(readingDefinition('tarot-spread')?.locales).toEqual([
      'en',
      'zh-Hant',
      'zh-Hans',
      'ko',
      'es',
      'ja',
    ])
    // es 变体（add-locales-eu-ja tasks 5.8）：数字命理默认 v6（v5 加防重复规则），v5 仍可选用；
    // 是否出售由 READING_EVAL_PENDING 决定
    expect(readingDefinition('numerology-full', 'es')?.prompt.version).toBe('numerology-full.v6')
    expect(
      readingDefinition('numerology-full', 'es', { promptVersion: 'numerology-full.v5' })?.prompt
        .version,
    ).toBe('numerology-full.v5')
    expect(
      readingDefinition('numerology-full', 'en', { promptVersion: 'numerology-full.v6' }),
    ).toBeUndefined()
    expect(readingDefinition('tarot-spread', 'es')?.prompt.version).toBe('tarot-spread.v4')
    expect(readingDefinition('numerology-full', 'en')?.prompt.version).toBe('numerology-full.v3')
    // es 真实评测已通过（readings@es-v2，2026-11-21），对访客开放
    expect(readingEvalPassed('numerology-full', 'es')).toBe(true)
    expect(readingEvalPassed('tarot-spread', 'es')).toBe(true)
    expect(readingEvalPassed('numerology-full', 'en')).toBe(true)
    // 繁中 / 简中代码默认与生产运行时设置一致为 v4（v2 / v3 仍在 versions 中）
    expect(readingDefinition('bazi-full', 'zh-Hans')?.prompt.version).toBe('bazi-full.v4')
    // 东方站英文从 v4 起，代码默认为 v5（英文标签数据）；v4 英文仍可经运行时设置选用（add-locales-eu-ja 5b.3）
    expect(readingDefinition('bazi-full', 'en')?.prompt.version).toBe('bazi-full.v5')
    expect(readingDefinition('ziwei-full', 'en')?.prompt.version).toBe('ziwei-full.v5')
    expect(
      readingDefinition('bazi-full', 'en', { promptVersion: 'bazi-full.v4' })?.prompt.version,
    ).toBe('bazi-full.v4')
    expect(readingDefinition('bazi-full', 'zh-Hant', { promptVersion: 'bazi-full.v5' })).toBe(
      undefined,
    )
    expect(readingDefinition('tarot-spread', 'zh-Hans')?.prompt.version).toBe('tarot-spread.v3')
    expect(readingDefinition('tarot-spread', 'ko')?.prompt.sections[0]).toBe('전체 흐름')
    expect(readingDefinition('bazi-full', 'ko')).toBeUndefined()
    expect(readingDefinition('__proto__')).toBeUndefined()
  })

  it('篡改的命盘被忽略：提示词只含服务端按原始输入复算的结果', () => {
    const tampered = {
      ...INPUT,
      chart: { dayMaster: 'gui', pillars: { day: { stem: 'gui', branch: 'hai' } } },
      dayMaster: 'gui',
    }
    const recomputed = bazi().recompute(tampered, NOW)
    expect(recomputed.input).not.toHaveProperty('chart')
    expect(recomputed.input).not.toHaveProperty('dayMaster')
    // 默认版本为 v4（annual 数据档）；v2 仍按 base 数据档复算
    const chart = computeChart(INPUT, { referenceYear: 2026 })
    const expected = annualChartSummary(chart, 2026)
    expect(recomputed.result).toEqual(expected)
    const v2 = readingDefinition('bazi-full', 'zh-Hant', { promptVersion: 'bazi-full.v2' })
    expect(v2?.recompute(tampered, NOW).result).toEqual(chartSummary(chart))
    expect(expected.dayMaster).not.toBe('gui')
    const [system, user] = readingMessages(bazi(), recomputed)
    expect(JSON.parse(user?.text ?? '')).toEqual({ kind: 'bazi-full', chart: expected })
    // 用户内容不进入固定前缀，前缀带 prompt caching 标记
    expect(system?.role).toBe('system')
    expect(system?.text).toBe(bazi().prompt.system)
    expect(system?.providerOptions).toEqual({
      anthropic: { cacheControl: { type: 'ephemeral' } },
    })
  })

  it('提示词不携带出生日期等原始输入', () => {
    const [, user] = readingMessages(bazi(), bazi().recompute(INPUT, NOW))
    expect(user?.text).not.toContain('1990')
    expect(user?.text).not.toContain('taipei')
  })

  it('非法输入返回 400，引擎的字段级问题放在 details', () => {
    expect(() => bazi().recompute({ ...INPUT, month: 'May' }, NOW)).toThrow(
      expect.objectContaining({ code: 'INVALID_READING_INPUT', status: 400 }),
    )
    expect(() => bazi().recompute({ ...INPUT, month: 2, day: 30 }, NOW)).toThrow(
      expect.objectContaining({
        status: 400,
        details: { issues: [{ field: 'day', code: 'invalid_date' }] },
      }),
    )
  })

  it('输入哈希与字段顺序无关，输入不同则不同', async () => {
    const a = await readingInputHash({ year: 1990, month: 5, location: { city: 'taipei' } })
    const b = await readingInputHash({ location: { city: 'taipei' }, month: 5, year: 1990 })
    const c = await readingInputHash({ year: 1990, month: 6, location: { city: 'taipei' } })
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(a).toBe(b)
    expect(c).not.toBe(a)
  })
})

describe('章节检查', () => {
  const full = bazi()
    .prompt.sections.map((title, i) => `## ${i === 0 ? `一、${title}` : title}\n\n內容 ${i}`)
    .join('\n\n')

  it('章节齐全时没有缺失，标题允许带编号前缀', () => {
    expect(missingSections(full, bazi().prompt.sections)).toEqual([])
  })

  it('列出缺失的章节，正文里出现章节名不算', () => {
    const partial = full.replace('## 財運', '財運').replace(/## 建議[\s\S]*$/, '')
    expect(missingSections(partial, bazi().prompt.sections)).toEqual(['財運', '建議'])
  })

  it('健康章节缺少就医提示时补在该章末尾，已有时不重复', () => {
    const patched = ensureHealthNotice(full, bazi())
    const health = patched.split('## 健康作息提示')[1]?.split('## ')[0] ?? ''
    expect(health).toContain('如有不適請諮詢專業醫師。')
    expect(ensureHealthNotice(patched, bazi())).toBe(patched)
  })

  it('保存的正文开头与结尾都有合规声明', () => {
    const saved = withDisclaimer(full, bazi())
    const note = `> ${bazi().disclaimer}`
    expect(saved.startsWith(note)).toBe(true)
    expect(saved.trimEnd().endsWith(note)).toBe(true)
  })
})

describe('其余详批的服务端复算（tasks.md 2.4）', () => {
  const kind = (name: string, locale?: string) => {
    const definition = readingDefinition(name, locale)
    if (!definition) throw new Error(`${name} missing`)
    return definition
  }

  it('紫微：按原始输入排盘，缺少时辰视为非法输入', () => {
    const recomputed = kind('ziwei-full').recompute({ ...INPUT, chart: { palaces: [] } }, NOW)
    const chart = computeZiwei(INPUT)
    if (chart.status !== 'ok') throw new Error('expected ok')
    const horoscope = ziweiHoroscope(INPUT, { startYear: 2026, years: READING_ANNUAL_YEARS })
    if (horoscope.status !== 'ok') throw new Error('expected ok')
    expect(recomputed.result).toEqual(ziweiAnnualSummary(chart, horoscope))
    const v2 = readingDefinition('ziwei-full', 'zh-Hant', { promptVersion: 'ziwei-full.v2' })
    expect(v2?.recompute(INPUT, NOW).result).toEqual(ziweiSummary(chart))
    expect(recomputed.input).not.toHaveProperty('chart')
    expect(JSON.stringify(recomputed.result)).not.toContain('1990')
    expect(() => kind('ziwei-full').recompute({ ...INPUT, time: null }, NOW)).toThrow(
      expect.objectContaining({ code: 'INVALID_READING_INPUT' }),
    )
  })

  it('궁합：两人分别复算并计分，客户端提交的分数被忽略', () => {
    const b = { ...INPUT, year: 1988, month: 2, day: 3, gender: 'male' } as const
    const recomputed = kind('saju-compat').recompute({ a: INPUT, b, score: 100 }, NOW)
    const expected = computeCompatibility(INPUT, b, { referenceYear: 2026 })
    expect(recomputed.result).toMatchObject({
      a: chartSummary(expected.charts[0]),
      b: chartSummary(expected.charts[1]),
      compatibility: { score: expected.score, base: expected.base },
    })
    expect(recomputed.input).toEqual({ a: INPUT, b })
    expect(() => kind('saju-compat').recompute({ a: INPUT }, NOW)).toThrow(
      expect.objectContaining({ status: 400 }),
    )
  })

  it('数字命理：只把数字交给模型，姓名不进入提示词', () => {
    const recomputed = kind('numerology-full').recompute(
      { year: 1987, month: 11, day: 29, name: 'Ada Lovelace', lifePath: 1 },
      NOW,
    )
    expect(recomputed.result).toMatchObject({
      lifePath: { value: 11, master: true },
      currentYear: 2026,
      name: { expression: expect.objectContaining({ value: expect.any(Number) }) },
    })
    const [, user] = readingMessages(kind('numerology-full'), recomputed)
    expect(user?.text).not.toContain('Ada')
    expect(user?.text).not.toContain('1987')
    expect(() => kind('numerology-full').recompute({ year: 2026, month: 2, day: 30 }, NOW)).toThrow(
      expect.objectContaining({ status: 400 }),
    )
  })

  it('个人年详批保留分别归约后的大师数，提示词与引擎版本同步', () => {
    const definition = kind('numerology-full')
    const recomputed = definition.recompute(
      { year: 1987, month: 9, day: 9, personalYear: { value: 4 } },
      new Date('2029-01-01T00:00:00Z'),
    )
    expect(recomputed.engineVersion).toBe('numerology@2')
    expect(definition.prompt.version).toBe('numerology-full.v3')
    const [, user] = readingMessages(definition, recomputed)
    expect(JSON.parse(user?.text ?? '').chart).toMatchObject({
      personalYear: { value: 22, master: true },
      currentYear: 2029,
    })
  })

  it('塔罗：按牌 id 在服务端查本语言牌义，单张牌阵与非法牌组拒绝', () => {
    const tarot = kind('tarot-spread', 'zh-Hant')
    const recomputed = tarot.recompute(
      { reading: 'three-card:major-00,major-01r,major-02', question: ' 工作？ ', cards: [] },
      NOW,
    )
    expect(recomputed.input).toEqual({
      reading: 'three-card:major-00,major-01r,major-02',
      question: '工作？',
    })
    const result = recomputed.result as { cards: { position: string; reversed: boolean }[] }
    expect(result.cards.map((card) => [card.position, card.reversed])).toEqual([
      ['過去', false],
      ['現在', true],
      ['未來', false],
    ])
    expect(() => tarot.recompute({ reading: 'daily:major-00' }, NOW)).toThrow(
      expect.objectContaining({ status: 400 }),
    )
    expect(() =>
      tarot.recompute({ reading: 'three-card:major-00,major-00,major-02' }, NOW),
    ).toThrow(expect.objectContaining({ status: 400 }))
  })

  it('没有健康章节的详批不补就医提示', () => {
    const text = '## 총평\n\n내용'
    expect(ensureHealthNotice(text, kind('saju-compat'))).toBe(text)
  })
})

// product-improve-ai-content tasks.md 3.2：解锁卡样例段落（D11 人工撰写，用户审定）
describe('样例段落', () => {
  const variants = READING_KINDS.flatMap((kind) =>
    (readingDefinition(kind)?.locales ?? []).map((locale) => ({
      kind,
      locale,
      sample: readingDefinition(kind, locale)?.sample ?? '',
    })),
  )

  it('已注册的详批在每种报告语言都有样例；解锁卡标题声明为虚构案例', () => {
    expect(new Set(variants.map((v) => v.kind))).toEqual(new Set(READING_KINDS))
    expect(variants).toHaveLength(26)
    for (const { locale, sample } of variants) {
      expect(sample.length).toBeGreaterThan(0)
      // 正文自身以「示例」（繁中「範例」，与流年页「查看完整範例報告」等站内用词一致）开头，解锁卡标题再声明为虚构案例（readings_unlock_sample）
      expect(sample).toMatch(
        /^(?:示例|範例|예시|In this sample|This sample|En esta carta de muestra|Esta tirada de tres cartas de muestra|サンプル)/,
      )
      const caption = JSON.parse(
        readFileSync(new URL(`../../../messages/${locale}/readings.json`, import.meta.url), 'utf8'),
      ).readings_unlock_sample as string
      const fictional = {
        en: /fictional/,
        es: /ficticio/,
        ko: /가상/,
        'zh-Hant': /虛構/,
        'zh-Hans': /虚构/,
        ja: /架空/,
      }[locale as 'en']
      expect(caption).toMatch(fictional)
    }
  })

  it('长度：中日韩 80–150 字（不计空白），英文与西语 50–90 词', () => {
    for (const { locale, sample } of variants) {
      if (locale === 'en' || locale === 'es') {
        const words = sample.split(/\s+/).length
        expect(words).toBeGreaterThanOrEqual(50)
        expect(words).toBeLessThanOrEqual(90)
      } else {
        const chars = sample.replace(/\s/g, '').length
        expect(chars).toBeGreaterThanOrEqual(80)
        expect(chars).toBeLessThanOrEqual(150)
      }
    }
  })

  it('东方站样例基于首页同一张虚构命盘（庚午 辛巳 庚辰 辛巳），西方站灵数为 Life Path 3', () => {
    const sample = (kind: string, locale: string) => readingDefinition(kind, locale)?.sample ?? ''
    expect(sample('bazi-full', 'zh-Hant')).toContain('庚午、辛巳、庚辰、辛巳')
    expect(sample('bazi-full', 'zh-Hans')).toContain('庚午、辛巳、庚辰、辛巳')
    expect(sample('saju-full', 'ko')).toContain('경오·신사·경진·신사')
    expect(sample('saju-compat', 'ko')).toContain('경오·신사·경진·신사')
    expect(sample('numerology-full', 'en')).toContain('Life Path 3')
    expect(sample('bazi-full', 'en')).toContain(
      'Geng Wu, Xin Si, Geng Chen and Xin Si (庚午 辛巳 庚辰 辛巳)',
    )
    expect(sample('ziwei-full', 'en')).toContain('Po Jun')
    // 出生星盘（第 23 组）：虚构 1990-05-15 10:30 里斯本，度数与宫位由 natal-chart.test.ts 按引擎复核
    expect(sample('natal-full', 'en')).toContain('24° Taurus in the 11th house')
    expect(sample('annual-west', 'en')).toContain('Personal Year 22')
    expect(sample('annual-west', 'es')).toContain('año personal 22')
    expect(sample('numerology-full', 'es')).toContain('número de vida 3')
    // 西语样例按术语表写牌名与正位（Oros / Bastos、al derecho）
    expect(sample('tarot-spread', 'es')).toMatch(/Ocho de Oros al derecho.*As de Bastos al derecho/)
  })

  it('通过合规检查：不含日期预言、病名或投资标的', () => {
    for (const { locale, sample } of variants) {
      expect(checkCompliance(sample, locale)).toEqual({ content: sample, violations: [] })
    }
  })
})
