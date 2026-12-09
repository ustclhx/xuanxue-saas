import { SolarTerm } from 'tyme4ts'
import { type AnnualRelationType, type ElementRole, relationsWith, roleOf } from './annual.ts'
import type { BaziChart } from './chart.ts'
import {
  BRANCHES,
  type Branch,
  branchElement,
  ELEMENTS,
  type Element,
  type PillarKey,
  STEMS,
  type Stem,
  stemElement,
  type TenGod,
} from './constants.ts'
import { yearFortune } from './fortune.ts'
import { MAX_YEAR, MIN_YEAR } from './input.ts'
import { hiddenStemsOf, type Qi, tenGodOf } from './pillars.ts'

/**
 * 十二流月（annual-report-2027 design 决策 1）：从立春起 12 个节令月，月界取「节」的精确时刻。
 * 只由已排好的命盘与公历年推算，不改 `computeChart` 输出与 ENGINE_VERSION。
 */

/** 流月关系在流年五类之外多一类「与流年同支」，供报告标出流年当令的月份 */
export type MonthlyRelationType = AnnualRelationType | 'sameBranch'

export type MonthlyRelation = {
  /** 本命四柱之一、当年流年（`annual`，与本命年柱 `year` 区分）或所属大运 */
  with: PillarKey | 'annual' | 'decade'
  type: MonthlyRelationType
}

/**
 * 流月的顺逆标记（annual-report-2027 design 决策 1「顺畅月与谨慎月」），年度详批只能从这里挑顺畅月、谨慎月：
 * - `careful`：天干、地支五行都是忌神，或与本命日柱、当年流年有冲或刑（先判，冲刑优先于喜用）；
 * - `smooth`：天干、地支五行都是喜用，且与日柱、流年没有冲刑；
 * - `neutral`：其余月份。
 * 只看日柱与流年：日柱代表自己，流年是全年的主轴；与其他柱、大运的冲刑由报告正文按 relations 说明。
 */
export type MonthOutlook = 'smooth' | 'careful' | 'neutral'

export function monthOutlookOf(month: {
  relations: readonly MonthlyRelation[]
  favorable: { stem: ElementRole; branch: ElementRole }
}): MonthOutlook {
  const tense = month.relations.some(
    (r) => (r.with === 'day' || r.with === 'annual') && (r.type === 'clash' || r.type === 'punish'),
  )
  const { stem, branch } = month.favorable
  if (tense || (stem === 'unfavorable' && branch === 'unfavorable')) return 'careful'
  if (stem === 'favorable' && branch === 'favorable') return 'smooth'
  return 'neutral'
}

export type MonthlyMonth = {
  /** 0–11，寅月为 0 */
  index: number
  stem: Stem
  branch: Branch
  /** 起始「节」的时刻（UTC ISO） */
  startsAt: string
  /** 起始「节」在北京时间的公历月份，色带与提示词都用它标「2月」「3月」 */
  gregorianMonth: number
  elements: { stem: Element; branch: Element }
  stemTenGod: TenGod
  branchTenGods: { stem: Stem; qi: Qi; tenGod: TenGod }[]
  relations: MonthlyRelation[]
  favorable: { stem: ElementRole; branch: ElementRole }
  /** 顺逆标记，规则见 `monthOutlookOf` */
  outlook: MonthOutlook
}

export type MonthlyOutlook = {
  year: number
  months: MonthlyMonth[]
  /** 不知道时辰：大运归属按估算时刻，逐月关系不含时柱 */
  approximate: boolean
}

export type YearMonth = { stem: Stem; branch: Branch; gregorianMonth: number }

/** tyme4ts 节气序号：0 为上一年冬至，3 为立春；节与中气交替，相邻两个「节」相差 2 */
const LICHUN_INDEX = 3
const BEIJING_OFFSET_MS = 8 * 3600_000

type MonthFrame = YearMonth & { startsAt: string }

/** 流月年份与排盘输入同一范围（1900–2100）；超出时 tyme4ts 会把年份解释成别的年代，直接拒绝 */
function assertYear(year: number) {
  if (!Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR)
    throw new RangeError(`Year must be an integer between ${MIN_YEAR} and ${MAX_YEAR}`)
}

function monthFrames(year: number): MonthFrame[] {
  assertYear(year)
  const lichun = SolarTerm.fromIndex(year, LICHUN_INDEX)
  return Array.from({ length: 12 }, (_, i) => {
    // tyme4ts 的节气时刻为北京时间
    const t = lichun
      .next(i * 2)
      .getJulianDay()
      .getSolarTime()
    // 月柱取交节后一分钟的八字月柱，与排盘同源
    const after = t.next(60)
    const month = after.getLunarHour().getEightChar().getMonth()
    const utc =
      Date.UTC(
        t.getYear(),
        t.getMonth() - 1,
        t.getDay(),
        t.getHour(),
        t.getMinute(),
        t.getSecond(),
      ) - BEIJING_OFFSET_MS
    return {
      stem: STEMS[month.getHeavenStem().getIndex()] as Stem,
      branch: BRANCHES[month.getEarthBranch().getIndex()] as Branch,
      gregorianMonth: t.getMonth(),
      startsAt: new Date(utc).toISOString(),
    }
  })
}

/** 不需要命盘：首页色带用，只给某年 12 个月的干支与公历月 */
export function yearMonths(year: number): YearMonth[] {
  return monthFrames(year).map(({ stem, branch, gregorianMonth }) => ({
    stem,
    branch,
    gregorianMonth,
  }))
}

/** 不需要命盘：某年立春（该年干支起点）的时刻（UTC ISO），首页色带小标的日期用 */
export function yearStartsAt(year: number): string {
  return (monthFrames(year)[0] as MonthFrame).startsAt
}

export function monthlyOutlook(chart: BaziChart, year: number): MonthlyOutlook {
  assertYear(year)
  const dayStem = STEMS.indexOf(chart.dayMaster)
  const pillars = (['year', 'month', 'day', 'hour'] as const).flatMap((key) => {
    const p = chart.pillars[key]
    return p ? [{ key, pillar: p }] : []
  })
  const fortune = yearFortune(year, dayStem)
  // 流月同属当年流年（立春到次年立春），所属大运按流年归属
  const decade = chart.fortune.decades.find((d) => d.startYear <= year && year <= d.endYear)
  const months = monthFrames(year).map((frame, index): MonthlyMonth => {
    const stemIdx = STEMS.indexOf(frame.stem)
    const branchIdx = BRANCHES.indexOf(frame.branch)
    const stemEl = ELEMENTS[stemElement(stemIdx)] as Element
    const branchEl = ELEMENTS[branchElement(branchIdx)] as Element
    const relations: MonthlyRelation[] = [
      ...pillars.flatMap(({ key, pillar }) => relationsWith(frame.stem, frame.branch, pillar, key)),
      ...relationsWith(frame.stem, frame.branch, fortune, 'annual' as const),
      ...(frame.branch === fortune.branch
        ? [{ with: 'annual' as const, type: 'sameBranch' as const }]
        : []),
      ...(decade ? relationsWith(frame.stem, frame.branch, decade, 'decade' as const) : []),
    ]
    const favorable = { stem: roleOf(chart, stemEl), branch: roleOf(chart, branchEl) }
    return {
      index,
      stem: frame.stem,
      branch: frame.branch,
      startsAt: frame.startsAt,
      gregorianMonth: frame.gregorianMonth,
      elements: { stem: stemEl, branch: branchEl },
      stemTenGod: tenGodOf(dayStem, stemIdx),
      branchTenGods: hiddenStemsOf(branchIdx).map(({ stem, qi }) => ({
        stem: STEMS[stem] as Stem,
        qi,
        tenGod: tenGodOf(dayStem, stem),
      })),
      relations,
      favorable,
      outlook: monthOutlookOf({ relations, favorable }),
    }
  })
  return { year, months, approximate: !chart.hourKnown }
}
