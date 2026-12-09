import type { YearlyToolLocale } from './paths.ts'

/**
 * 各语言的搜索主词（annual-report-2027 design 决策 4，2026-12-09 核实）：Title、H1、描述都以 `lead` 开头，
 * Title 另须带上 `also` 里的词。换年或重新核实主词时改这里，单测按它检查各语言文案与页面输出。
 * 单独成文件：paths.ts 经工具注册表进首页脚本，主词表只给测试用，不进首页包（首页预算只减不增）。
 */
export const YEARLY_TOOL_KEYWORDS: Readonly<
  Record<YearlyToolLocale, { readonly lead: string; readonly also: readonly string[] }>
> = {
  'zh-Hant': { lead: '2027運勢', also: ['2027流年', '八字', '紫微'] },
  'zh-Hans': { lead: '2027运势', also: ['2027流年'] },
  ko: { lead: '2027 운세', also: ['2027 사주', '신년운세'] },
  ja: { lead: '2027年 運勢', also: ['四柱推命', '無料'] },
  en: { lead: '2027 Chinese Horoscope', also: ['BaZi 2027'] },
}
