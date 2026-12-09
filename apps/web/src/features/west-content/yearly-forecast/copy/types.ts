/**
 * 西方站年度报告页的界面文字与正文（annual-report-2027 design 决策 7）。en、es 各自撰写（es 不逐字对应 en），
 * 由 loader 按页面语言动态导入，只有当前语言的文案进入页面数据。数字的主题、关键词与月份名沿用
 * personal year 页的 PERSONAL_YEAR_COPY（同一组数字在两页说法一致）。
 * 文案中的 `{name}` 为占位符，由东方站流年页的 `fill()` 替换；数据只含字符串，可随 loader 序列化。
 */
export interface YearlyForecastCopy {
  readonly seo: { readonly title: string; readonly description: string }
  /** 面包屑与内链区块里本页的名称（主词，同注册表 titles） */
  readonly crumb: string
  readonly h1: string
  readonly intro: string
  readonly form: {
    readonly label: string
    readonly date: string
    readonly time: string
    readonly place: string
    readonly placePlaceholder: string
    readonly placeClear: string
    readonly placeTypeMore: string
    readonly placeNone: string
    readonly placeLoading: string
    readonly placeFailed: string
    /** 时间与地点可不填：说明填了能多看到什么 */
    readonly optionalHint: string
    readonly errors: {
      readonly date: string
      readonly dateRange: string
      readonly time: string
    }
    readonly browserNote: string
    readonly submit: string
  }
  readonly result: {
    /** `{year}` 报告年 */
    readonly yearTitle: string
    /** 个人年数字环的读屏名：`{value}` */
    readonly yearRing: string
    /** 个人年为主数时的读屏名（不念斜杠，免得被读成日期或分数）：`{master}`、`{value}` */
    readonly yearRingMaster: string
    /** 大数字写成「22/4」时的说明：`{label}`（22/4）、`{master}`、`{value}` */
    readonly yearMasterNote: string
    /** 主题行：`{theme}` */
    readonly yearTheme: string
    readonly monthsTitle: string
    readonly monthsLead: string
    /** 个人月格子的读屏名：`{month}`、`{value}`、`{keyword}` */
    readonly monthCell: string
    /** 个人月为主数时的读屏名：`{month}`、`{master}`、`{value}`、`{keyword}` */
    readonly monthCellMaster: string
    /** 月份格子里出现主数（11/2、22/4）时格子下的一行提示 */
    readonly monthsMasterNote: string
    readonly skyTitle: string
    /** 慢行星行运块的说明 */
    readonly skyLead: string
    /** 慢行星表的列名：行星、星座、日期、本命宫位 */
    readonly skyCols: readonly [string, string, string, string]
    /** 日期格：全年都在此座 / 年内进入 `{date}` / 年内离开 `{date}` / 进出都在年内 `{from}`、`{to}` */
    readonly allYear: string
    readonly fromDate: string
    readonly untilDate: string
    readonly dateRange: string
    /** 逆行退回上一个星座时附在日期后 */
    readonly backByRetrograde: string
    readonly retroTitle: string
    readonly retroLead: string
    /** 水逆表的列名：日期、星座、本命宫位（开始 → 结束） */
    readonly retroCols: readonly [string, string, string]
    /** 两张表下的小字：日期按访客设备的时区；宫位制 */
    readonly skyNote: string
    /** 出生地纬度超过 66° 时代替 skyNote 的宫位制说明 */
    readonly skyNoteHighLatitude: string
    /** 没填出生时间与地点时代替行运块的提示 */
    readonly skyNeedsBirth: string
    readonly engineFailed: string
    readonly loading: string
    /** 解锁卡之前的一句：回退到数字命理详批时 */
    readonly unlockLead: string
    /** 解锁卡挂年度详批（annual-west）时 */
    readonly unlockLeadAnnual: string
  }
  readonly article: {
    readonly title: string
    readonly sections: readonly { readonly heading: string; readonly body: string }[]
  }
  readonly faq: readonly { readonly q: string; readonly a: string }[]
  readonly linksTitle: string
  /** 「查看完整示例报告」：notice 写明是虚构样例生日生成的示例 */
  readonly sample: {
    readonly show: string
    readonly hide: string
    readonly title: string
    readonly notice: string
    readonly loading: string
    readonly failed: string
  }
  /** 地名数据署名 */
  readonly attribution: { readonly before: string; readonly middle: string; readonly after: string }
}
