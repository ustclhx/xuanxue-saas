/**
 * 年度详批的共用常量与纯函数（annual-report-2027 design 决策 2、4）。
 * 不含提示词、不导入 catalog：流年页、首页色带与解锁卡在客户端导入，不能把提示词打进页面包。
 */

/**
 * 年度详批的报告年份。请求不带年份，由服务端按此复算；换年只改这里与 SEASON_YEARS。
 */
export const ANNUAL_REPORT_YEAR = 2027

/** 东方站年度详批；关闭或不可用时流年页回退到终身详批 */
export const ANNUAL_EAST_KIND = 'annual-east'
/** 西方站年度详批（第二批）；关闭、未注册或不可用时年度报告页回退到数字命理详批 */
export const ANNUAL_WEST_KIND = 'annual-west'

export type AnnualSite = 'east' | 'west'
export type AnnualFallbackKind = 'bazi-full' | 'saju-full' | 'numerology-full'
export type AnnualKind = typeof ANNUAL_EAST_KIND | typeof ANNUAL_WEST_KIND
/** 年度报告页解锁卡可能挂的详批类型 */
export type AnnualUnlockKind = AnnualKind | AnnualFallbackKind

/** 各站的年度详批类型 */
export function annualKindOf(site: AnnualSite): AnnualKind {
  return site === 'west' ? ANNUAL_WEST_KIND : ANNUAL_EAST_KIND
}

/**
 * 年度详批不可用时的解锁卡（spec「年度详批开关回退」）：东方站韩语为 사주，其余语言为八字；
 * 西方站为数字命理详批（design 决策 7）
 */
export function annualFallbackKind(locale: string, site: AnnualSite = 'east'): AnnualFallbackKind {
  if (site === 'west') return 'numerology-full'
  return locale === 'ko' ? 'saju-full' : 'bazi-full'
}

/** 年度报告页解锁卡的详批类型：本站年度详批可用时用它，否则回退到终身详批 */
export function annualUnlockKind(
  locale: string,
  annualAvailable: boolean,
  site: AnnualSite = 'east',
): AnnualKind | AnnualFallbackKind {
  return annualAvailable ? annualKindOf(site) : annualFallbackKind(locale, site)
}

/** 十二流月起始的「节」，顺序同 `monthlyOutlook().months`（寅月立春起） */
export const MONTH_TERMS = [
  'lichun',
  'jingzhe',
  'qingming',
  'lixia',
  'mangzhong',
  'xiaoshu',
  'liqiu',
  'bailu',
  'hanlu',
  'lidong',
  'daxue',
  'xiaohan',
] as const
export type MonthTerm = (typeof MONTH_TERMS)[number]

const STEM_HANZI = '甲乙丙丁戊己庚辛壬癸'
const BRANCH_HANZI = '子丑寅卯辰巳午未申酉戌亥'
const STEM_HANGUL = '갑을병정무기경신임계'
const BRANCH_HANGUL = '자축인묘진사오미신유술해'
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
const STEM_PINYIN = ['Jia', 'Yi', 'Bing', 'Ding', 'Wu', 'Ji', 'Geng', 'Xin', 'Ren', 'Gui']
const BRANCH_PINYIN = [
  'Zi',
  'Chou',
  'Yin',
  'Mao',
  'Chen',
  'Si',
  'Wu',
  'Wei',
  'Shen',
  'You',
  'Xu',
  'Hai',
]
export const EN_MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const

export interface MonthGanzhi {
  readonly hanzi: string
  readonly hangul: string
  readonly pinyin: string
}

/** 干支 key（`ren`、`yin`）→ 汉字、韩文与拼音写法 */
export function monthGanzhi(stem: string, branch: string): MonthGanzhi {
  const s = STEM_KEYS.indexOf(stem)
  const b = BRANCH_KEYS.indexOf(branch)
  if (s === -1 || b === -1) throw new Error(`Unknown stem or branch ${stem} ${branch}`)
  return {
    hanzi: `${STEM_HANZI[s]}${BRANCH_HANZI[b]}`,
    hangul: `${STEM_HANGUL[s]}${BRANCH_HANGUL[b]}`,
    pinyin: `${STEM_PINYIN[s]} ${BRANCH_PINYIN[b]}`,
  }
}

/**
 * 逐月小节标题（不含 `### `），模型照抄数据中的这一行，确定性检查按同一函数核对。
 * 十二个节令月的公历月各不相同；丑月落在次年 1 月，标题注明「次年」，正文不写四位年份加月份
 * （compliance.ts 把「年份 + 月份 + 断言语气」视为日期预言）。
 */
export function monthHeading(
  locale: string,
  month: { readonly stem: string; readonly branch: string; readonly gregorianMonth: number },
  index: number,
): string {
  const g = monthGanzhi(month.stem, month.branch)
  const next = index === 11
  const n = month.gregorianMonth
  switch (locale) {
    case 'zh-Hant':
    case 'zh-Hans':
      return `${next ? '次年' : ''}${n}月 ${g.hanzi}月`
    case 'ja':
      return `${next ? '翌年' : ''}${n}月 ${g.hanzi}月`
    case 'ko':
      return `${next ? '이듬해 ' : ''}${n}월 ${g.hangul}(${g.hanzi})월`
    default:
      return `${EN_MONTH_NAMES[n - 1]}${next ? ' (following year)' : ''} · ${g.hanzi} ${g.pinyin} month`
  }
}
