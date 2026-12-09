import type { AnnualRelationType } from '@xuanxue/bazi'
import type { MajorStar, Mutagen, PalaceKey } from '@xuanxue/bazi/ziwei'

/**
 * 个人 2027 流年工具的正文与界面词（openspec content-growth-v2-tools 第 7 组；设计稿
 * content-growth-v2-tools/Liunian2027.dc.html）。五种语言各自撰写（zh-Hant 不是字形转换，ko、ja 按当地搜索词另写），
 * 由 loader 按页面语言动态导入，只有当前语言的文案进入页面数据。
 *
 * 十神、五行、柱名沿用 Paraglide `messages/<locale>/bazi.json`；这里只放本工具独有的文字。
 * 文案中的 `{name}` 为占位符，由 `fill()` 替换；数据只含字符串，可随 loader 序列化。
 */
export interface YearlyToolCopy {
  readonly seo: { readonly title: string; readonly description: string }
  /** 面包屑与内链区块里本页的名称（主词） */
  readonly crumb: string
  readonly h1: string
  readonly intro: string
  readonly submit: string
  readonly result: {
    readonly natalTitle: string
    readonly yearTitle: string
    /** 流年干支卡下的起止说明 */
    readonly yearSpan: string
    readonly yearLabel: string
    readonly tenGodTitle: string
    readonly tenGodLead: string
    readonly tenGodCols: readonly [string, string, string, string]
    readonly stemRow: string
    readonly branchRow: string
    /** 地支行的藏干说明：`{list}` 为「丁（正官）、乙（正财）」一类列表 */
    readonly hiddenNote: string
    readonly favorable: string
    readonly unfavorable: string
    readonly relTitle: string
    readonly relLead: string
    readonly relCols: readonly [string, string]
    readonly decadeLabel: string
    /** 大运行的补充：`{gz}` 为大运干支 */
    readonly decadeValue: string
    readonly decadeStart: string
    readonly noDecade: string
    readonly relTypes: Readonly<Record<AnnualRelationType, string>>
    readonly relNone: string
    readonly relSeparator: string
    readonly taiSuiTitle: string
    readonly taiSuiZhi: string
    readonly taiSuiChong: string
    readonly taiSuiNone: string
    readonly favorTitle: string
    readonly favorText: string
    readonly ruleNote: string
    /** 未填时辰时的近似说明（spec「不知道出生时辰」） */
    readonly approximate: string
    /** 详批按钮之前的一句：说明详批含流年逐年章节 */
    readonly unlockLead: string
    /** 解锁卡挂年度详批（annual-east）时的引导语 */
    readonly unlockLeadAnnual: string
    /** 紫微流年块（annual-report-2027 决策 4）：需要时辰 */
    readonly ziweiTitle: string
    /** `{palace}` 为流年命宫落入的本命宫位 */
    readonly ziweiLead: string
    /** `{decade}` 为所在大限的本命宫位；年龄超出命盘大限范围时引擎给不出大限，这一句省略 */
    readonly ziweiDecade: string
    /** 四化表的说明 */
    readonly ziweiTable: string
    readonly ziweiCols: readonly [string, string, string]
    /** 没填时辰时代替紫微流年块的提示 */
    readonly ziweiNeedsHour: string
    /**
     * 关键月预告：`{date}` 为起始节的日期（落在次年时带年份），`{gz}` 为月干支，`{relations}` 为与本命各柱的关系。
     * 流年按立春算，十二个月的最后一个在次年 1 月，所以文案说「丁未流年」而不说「2027 年」。
     */
    readonly keyMonthTitle: string
    readonly keyMonthText: string
    /** 关系列表的一项：`{pillar}` 柱名，`{type}` 关系名 */
    readonly keyMonthRelation: string
  }
  /**
   * 紫微宫名、星名与四化。共用文案 `messages/<locale>/bazi.json` 没有该语言的紫微术语（ko），
   * 或写法不适合放进句子时（中文共用宫名除命宫外不带「宫」字）由本页提供；未提供的沿用共用文案。
   */
  readonly ziweiTerms?: {
    readonly palaces?: Readonly<Record<PalaceKey, string>>
    readonly stars?: Readonly<
      Partial<Record<MajorStar | 'wenchang' | 'wenqu' | 'zuofu' | 'youbi', string>>
    >
    readonly mutagens?: Readonly<Record<Mutagen, string>>
  }
  readonly article: {
    readonly title: string
    readonly sections: readonly { readonly heading: string; readonly body: string }[]
  }
  readonly faq: readonly { readonly q: string; readonly a: string }[]
  readonly linksTitle: string
  /** 「查看完整示例报告」（annual-report-2027 决策 3）：notice 写明是虚构样例命盘生成的示例 */
  readonly sample: {
    readonly show: string
    readonly hide: string
    readonly title: string
    readonly notice: string
    readonly loading: string
    readonly failed: string
  }
}

/** 把 `{key}` 换成对应值；未提供的键保持原样，便于测试发现遗漏 */
export function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match)
}
