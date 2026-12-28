import type { SiteId } from '@xuanxue/config'
import { BUILD_DATE } from '../../tools/build-date.ts'
import { type DirectoryEntry, siteTools } from '../../tools/directory.ts'
import { TOOL_ROUTES, type ToolRoute } from '../../tools/registry.ts'

// 首页精选的配置与选择（openspec content-growth-v2-tools 决策 5，specs/tool-directory「首页精选由主卡、副卡与季节位组成」；
// 设计稿 docs/design/prototypes/content-growth-v2-tools/Main.dc.html、HomeWest.dc.html、HomeEastKo.dc.html、Nav.dc.html）。
// 只含 id 与纯函数，不引用文案：首页（data.ts）与页头下拉（site-header.tsx）共用同一份选择结果。
// 这里引用的 id 可以先于工具上线：当前语言没有页面的 id 自动跳过，由列表中下一个有页面的工具顺补。

/** 主卡 1 张 */
export const FEATURED_MAIN_LIMIT = 1
/**
 * 副卡上限：东方站 4 张；西方站原为 3 张（Proposals 提议 3），出生星盘上线后增至 4 张
 * （第二批默认 B12，设计稿 content-growth-v2-batch2/HomeWestB.dc.html）
 */
export const FEATURED_SECONDARY_LIMIT: Readonly<Record<SiteId, number>> = { east: 4, west: 4 }
/** 页头工具下拉列出的精选工具上限（Nav.dc.html、NavWestB.dc.html：主卡 + 季节位 + 副卡，最多 5 项） */
export const FEATURED_NAV_LIMIT = 5

export interface SeasonWindow {
  /** 起止日期（含），YYYY-MM-DD，与构建日期比较 */
  readonly from: string
  readonly until: string
  /** 当季年份 */
  readonly year: number
  /** 季节位左上角的小标 */
  readonly badge: string
  /** 季节位的链接：有页面的第一个为按钮，其后（最多 SEASON_LINK_LIMIT 个）为文字链接 */
  readonly links: readonly string[]
  /** 个别语言的链接顺序 */
  readonly linksByLocale?: Readonly<Partial<Record<string, readonly string[]>>>
}

export interface FeaturedConfig {
  /** 主卡候选，取第一个有页面的 */
  readonly main: readonly string[]
  /** 副卡候选，按顺序取前几个有页面的 */
  readonly secondary: readonly string[]
  readonly secondaryByLocale?: Readonly<Partial<Record<string, readonly string[]>>>
  readonly seasonal: readonly SeasonWindow[]
  /** 季节窗口之外（或窗口内没有已上线的内容）时季节位放的每日入口 */
  readonly offSeason: readonly string[]
  /** 精选区下方「全部工具」一行全年固定的文字链接（不随季节切换） */
  readonly pinned?: readonly string[]
  /** 年度色带（annual-report-2027 决策 5）：没有年度报告页的站点不配 */
  readonly annual?: AnnualConfig
}

export interface AnnualConfig {
  /**
   * 色带按钮：各年份的个人年度报告页。按年份登记，换年时没有登记该年报告页就不显示色带，
   * 不会把新一年的色带链到上一年的工具
   */
  readonly reports: Readonly<Partial<Record<number, string>>>
  /** 色带里的文字链接（最多 ANNUAL_LINK_LIMIT 个），按年份生成；当前语言没有页面的跳过 */
  readonly links: (year: number) => readonly string[]
  readonly linksByLocale?: Readonly<Partial<Record<string, (year: number) => readonly string[]>>>
  /**
   * 色带出现期间季节位换回每日入口；false 时季节位照旧（西方站月相）。
   * 季节位照旧时页头下拉也照旧，年度报告页不进下拉（featuredNavTools）
   */
  readonly seasonYields: boolean
}

/** 色带里的文字链接上限（设计稿 annual-2027-entry SPEC §2） */
export const ANNUAL_LINK_LIMIT = 2

/**
 * 已有年度报告页的语言（annual-report-2027 决策 5）：色带与首屏跳转只在季节窗口内、且当前语言在列表里时渲染。
 * 东方站五种语言的流年页都已上线（日语为 `/ja/年間運勢`）；西方站为 `/yearly-forecast`（en）与 `/es/pronostico-anual`（es）。
 */
export const ANNUAL_REPORT_LOCALES: Readonly<Record<SiteId, readonly string[]>> = {
  east: ['zh-Hant', 'zh-Hans', 'ko', 'ja', 'en'],
  west: ['en', 'es'],
}

/** 季节位链接上限：1 个按钮 + 最多 2 个文字链接 */
export const SEASON_LINK_LIMIT = 3

/** 年度生肖枢纽的注册表 id 随年份生成（yearly 集合登记为 `yearly-<年份>`） */
export const yearlyHubId = (year: number) => `yearly-${year}`

/** 个人年度流年工具的注册表 id（第 7 组登记时使用） */
export const YEARLY_TOOL_ID = 'yearly-tool'

/**
 * 某一年的季节窗口：上一年 12-01 至该年 2 月末（使用者 2026-11-23 确认），之后季节位换回每日运势。
 * 起止日期与小标都由年份算出，下一年只需把年份与干支加进 SEASON_YEARS。
 */
function yearWindow(year: number) {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  return {
    from: `${year - 1}-12-01`,
    until: `${year}-02-${leap ? 29 : 28}`,
    year,
    badge: String(year),
  }
}

/**
 * 当季年份。换年时在这里加一个年份，并在各站 `annual.reports` 登记该年的年度报告页（没登记就不显示色带）；
 * 年干支（季节位与色带的大字，featured-data.ts 的 yearMark）、色带小标里的立春日期与十二个月都按年份在构建时由排盘引擎算出
 * （scripts/annual-months.ts），不用手填。本文件进全站页头，只管选择，不带这些数据。
 */
const SEASON_YEARS: readonly number[] = [2027]

/**
 * 精选配置（design 决策 5 的表）。东方站：主卡八字排盘 / 만세력 / 四柱推命 / BaZi Calculator；
 * 副卡依次为合盘、紫微、生肖配对、塔罗，韩语在季节之外补토정비결；其后是没有前述工具的语言的顺补项。
 * 西方站按设计稿 HomeWest：主卡三张牌塔罗，季节位月相；出生星盘上线后按 HomeWestB（默认 B12）副卡 4 张、
 * Birth Chart 居首，其后星座配对、Life Path、Numerology Calculator（季节之外月相排在 Birth Chart 之后）。
 */
export const FEATURED: Readonly<Record<SiteId, FeaturedConfig>> = {
  east: {
    main: ['bazi'],
    secondary: [
      'saju-gunghap',
      'ziwei',
      'zodiac-pair',
      'tarot-three-card',
      'tojeong',
      'almanac',
      'zodiac',
      'mingpan',
    ],
    secondaryByLocale: {
      en: ['saju-gunghap', 'zodiac-pair', 'ziwei', 'tarot-three-card', 'tarot-card-index'],
    },
    seasonal: SEASON_YEARS.map((year) => ({
      ...yearWindow(year),
      links: [YEARLY_TOOL_ID, yearlyHubId(year)],
      linksByLocale: {
        // 韩语季节位按钮为토정비결，文字链接为신년 사주与 2027년 띠（与其他语言一样链接年度生肖枢纽）
        ko: ['tojeong', YEARLY_TOOL_ID, yearlyHubId(year)],
        en: [yearlyHubId(year), YEARLY_TOOL_ID],
      },
    })),
    offSeason: ['daily'],
    // 日干查询入口页（四种语言各一页）：与「全部工具」同一行的文字链接，没有该页的语言自动跳过
    pinned: ['day-master'],
    annual: {
      // 个人流年工具目前是 2027 丁未年的页面（yearly-tool/paths.ts），日语走常青地址 `/ja/年間運勢`
      reports: { 2027: YEARLY_TOOL_ID },
      links: (year) => [yearlyHubId(year)],
      // 韩语多一条토정비결，排在生肖前面
      linksByLocale: { ko: (year) => ['tojeong', yearlyHubId(year)] },
      seasonYields: true,
    },
  },
  west: {
    main: ['tarot-three-card', 'life-path'],
    secondary: [
      'birth-chart',
      'moon-phase-today',
      'western-zodiac-compatibility',
      'life-path',
      'numerology-calculator',
      'life-path-compatibility',
    ],
    seasonal: SEASON_YEARS.map((year) => ({
      ...yearWindow(year),
      links: ['moon-phase-today', 'full-moon-calendar'],
    })),
    offSeason: ['daily-numerology'],
    // personal year 与塔罗年度牌计算器全年在首页各有一个固定入口（英、西语都有这两页）
    pinned: ['personal-year', 'tarot-year-card'],
    annual: {
      // 年度报告页（west-content/yearly-forecast/paths.ts）；色带没有文字链接，季节位仍是月相（SPEC §1、§5）
      reports: { 2027: 'yearly-forecast' },
      links: () => [],
      seasonYields: false,
    },
  },
}

export type FeaturedSeason =
  | {
      readonly kind: 'year'
      readonly badge: string
      /** 当季年份（东方站季节位的装饰大字按它取该年干支） */
      readonly year: number
      readonly links: readonly DirectoryEntry[]
    }
  | { readonly kind: 'daily'; readonly links: readonly [DirectoryEntry] }

export interface FeaturedAnnual {
  readonly year: number
  /** 按钮：个人年度报告页 */
  readonly report: DirectoryEntry
  /** 文字链接 */
  readonly links: readonly DirectoryEntry[]
}

export interface FeaturedSelection {
  readonly main: DirectoryEntry | null
  /** 年度色带；窗口外、当前语言没有年度报告页时为 null */
  readonly annual: FeaturedAnnual | null
  readonly season: FeaturedSeason | null
  readonly secondary: readonly DirectoryEntry[]
  /** 全年固定的文字链接 */
  readonly pinned: readonly DirectoryEntry[]
}

/**
 * 按站点、语言与构建日期选出主卡、年度色带、季节位与副卡。只取登记在本站、当前语言有页面的工具，链接不跨站；
 * 色带与季节位用到的工具不再占副卡，每个工具在首页只出现一次。
 * 色带出现时（季节窗口内、当前语言在 `annualLocales` 里、该年的报告页已登记且本语言有页面）东方站季节位换回每日入口，西方站月相不变。
 */
export function selectFeatured(
  site: SiteId,
  locale: string,
  routes: readonly ToolRoute[] = TOOL_ROUTES,
  today: string = BUILD_DATE,
  annualLocales: Readonly<Record<SiteId, readonly string[]>> = ANNUAL_REPORT_LOCALES,
  featured: Readonly<Record<SiteId, FeaturedConfig>> = FEATURED,
): FeaturedSelection {
  const config = featured[site]
  const tools = siteTools(site, locale, routes, today)
  const pick = (ids: readonly string[]) =>
    ids.flatMap((id) => {
      const tool = tools.get(id)
      return tool ? [tool] : []
    })

  const main = pick(config.main)[0] ?? null
  const window = config.seasonal.find((entry) => entry.from <= today && today <= entry.until)
  const annual = selectAnnual()
  const yearLinks =
    window && !(annual && config.annual?.seasonYields)
      ? pick(window.linksByLocale?.[locale] ?? window.links)
          .filter((tool) => tool.id !== main?.id)
          .slice(0, SEASON_LINK_LIMIT)
      : []
  const daily = pick(config.offSeason)[0]
  const season: FeaturedSeason | null =
    window && yearLinks.length > 0
      ? { kind: 'year', badge: window.badge, year: window.year, links: yearLinks }
      : daily
        ? { kind: 'daily', links: [daily] }
        : null

  const used = new Set([
    main?.id,
    ...(annual ? [annual.report, ...annual.links] : []).map((tool) => tool.id),
    ...(season?.links ?? []).map((tool) => tool.id),
  ])
  const secondary = pick(config.secondaryByLocale?.[locale] ?? config.secondary)
    .filter((tool) => !used.has(tool.id))
    .slice(0, FEATURED_SECONDARY_LIMIT[site])
  // 固定链接的工具不在精选候选里（配置约定），这里不再去重
  return { main, annual, season, secondary, pinned: pick(config.pinned ?? []) }

  function selectAnnual(): FeaturedAnnual | null {
    if (!window || !config.annual || !annualLocales[site].includes(locale)) return null
    const reportId = config.annual.reports[window.year]
    const report = reportId ? pick([reportId])[0] : undefined
    if (!report) return null
    const links = (config.annual.linksByLocale?.[locale] ?? config.annual.links)(window.year)
    return {
      year: window.year,
      report,
      links: pick(links).slice(0, ANNUAL_LINK_LIMIT),
    }
  }
}

/**
 * 页头工具下拉里的精选工具（Nav.dc.html、NavWestB.dc.html）：主卡、季节位的年度内容、副卡，最多 5 项。
 * 首页出现年度色带且季节位让位时（东方站），让出的那一行由色带的年度报告页补上（下拉里仍是「2027 流年」）；
 * 西方站季节位不让位，下拉照旧（NavWestB 的五项），年度报告页从色带、页脚与「全部工具」进入。
 * 季节位只取按钮那一项（画板上季节位在下拉里只占一行，如「2027 流年」「Moon Phase Today」），文字链接不进下拉；
 * 西方站出生星盘上线后下拉为 Three-Card Tarot、Birth Chart、Moon Phase Today、Zodiac Compatibility、Life Path
 * （默认 B13：Birth Chart 替换 Numerology Calculator）。
 * 每日运势在导航中单列，「历法与生肖」分组的工具列在分组里，都不重复出现在这里。
 */
export function featuredNavTools(selection: FeaturedSelection): DirectoryEntry[] {
  return [
    ...(selection.main ? [selection.main] : []),
    ...(selection.annual && selection.season?.kind !== 'year' ? [selection.annual.report] : []),
    ...(selection.season?.kind === 'year' ? selection.season.links.slice(0, 1) : []),
    ...selection.secondary,
  ]
    .filter((tool) => tool.navGroup !== 'calendar')
    .slice(0, FEATURED_NAV_LIMIT)
}
