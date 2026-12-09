import { yearMonths } from '@xuanxue/bazi'
import type { Database, SettingKey } from '@xuanxue/db'
import { describe, expect, it, vi } from 'vitest'
import { ANNUAL_REPORT_YEAR, annualUnlockKind, monthHeading } from './annual-report.ts'
import { annualUnlockKindFor } from './annual-unlock.server.ts'
import { fixMonths, guardApplies, readingGuardMonths } from './guard.ts'

const months = yearMonths(ANNUAL_REPORT_YEAR)
const july = months[5] as (typeof months)[number]
const january = months[11] as (typeof months)[number]

describe('流月标题', () => {
  it('五种语言按公历月写出干支；末月标明次年', () => {
    expect(july).toMatchObject({ stem: 'ding', branch: 'wei', gregorianMonth: 7 })
    expect(monthHeading('zh-Hant', july, 5)).toBe('7月 丁未月')
    expect(monthHeading('zh-Hans', january, 11)).toBe('次年1月 癸丑月')
    expect(monthHeading('ja', january, 11)).toMatch(/^翌年1月/)
    expect(monthHeading('ko', july, 5)).toBe('7월 정미(丁未)월')
    expect(monthHeading('en', july, 5)).toBe('July · 丁未 Ding Wei month')
  })
})

describe('年度详批解锁类型', () => {
  it('开放时用 annual-east，关闭时回退到同站全盘详批（韩语为 saju-full）', () => {
    expect(annualUnlockKind('zh-Hant', true)).toBe('annual-east')
    expect(annualUnlockKind('zh-Hant', false)).toBe('bazi-full')
    expect(annualUnlockKind('ko', false)).toBe('saju-full')
  })

  function deps(values: Partial<Record<SettingKey, unknown>>) {
    const query = {
      from: () => query,
      where: () => query,
      limit: vi.fn(async () => [
        { key: 'deepseek-flash', provider: 'deepseek', providerModelId: 'x' },
      ]),
    }
    return {
      settings: { store: { find: vi.fn(async (key: SettingKey) => values[key]) } },
      db: { select: () => query } as unknown as Database,
      aiEnv: { AI_TEXT_EGRESS: 'direct', DEEPSEEK_API_KEY: 'test-key' } as const,
    }
  }
  const on = {
    'readings.annual-east.enabled': true,
    'readings.annual-east.modelKey': 'deepseek-flash',
  } as const

  it('代码默认关闭时回退；后台打开后返回 annual-east；管理员可预览关闭的开关', async () => {
    expect(await annualUnlockKindFor(deps({}), 'zh-Hant')).toBe('bazi-full')
    expect(await annualUnlockKindFor(deps({}), 'ko')).toBe('saju-full')
    expect(await annualUnlockKindFor(deps(on), 'ko')).toBe('annual-east')
    const off = { ...on, 'readings.annual-east.enabled': false }
    expect(await annualUnlockKindFor(deps(off), 'en')).toBe('bazi-full')
    expect(await annualUnlockKindFor(deps(off), 'en', { adminPreview: true })).toBe('annual-east')
  })

  it('没有年度详批定义的语言直接回退', async () => {
    expect(await annualUnlockKindFor(deps(on), 'es')).toBe('bazi-full')
  })
})

describe('流月干支兜底', () => {
  const guard = readingGuardMonths('annual-east')

  it('只对年度详批生效', () => {
    expect(guard).toHaveLength(12)
    expect(readingGuardMonths('bazi-full')).toEqual([])
    expect(guardApplies('annual-east.v1')).toBe(true)
  })

  it('改正标题与正文中写错的流月干支，正确的不动', () => {
    const wrong = '### 7月 戊申月\n\n7月（戊申月）宜放慢。戊申月（8月）較順。'
    const fixed = fixMonths(wrong, guard, 'zh-Hant')
    expect(fixed.text).toBe('### 7月 丁未月\n\n7月（丁未月）宜放慢。戊申月（8月）較順。')
    expect(fixed.months).toBe(2)
    const again = fixMonths(fixed.text, guard, 'zh-Hant')
    expect(again).toMatchObject({ months: 0, unresolved: 0 })
  })

  it('韩语与英文的配对同样改正；带年份的月份不当作流月', () => {
    expect(fixMonths('7월(무신(戊申)월)', guard, 'ko').text).toBe('7월(정미(丁未)월)')
    expect(fixMonths('July (Wu Shen)', guard, 'en').text).toBe('July (Ding Wei)')
    expect(fixMonths('2026年7月（戊申月）', guard, 'zh-Hant').months).toBe(0)
  })
})
