import type { Branch, Stem } from '@xuanxue/bazi'
import type { SiteId } from '@xuanxue/config'
import { PageWidth, ToolLabel } from '@xuanxue/ui/project'
import { m } from '../../../paraglide/messages.js'
import { currentAppLocale } from '../../i18n/page-locale.ts'
import { BRANCH_HANGUL, BRANCH_HANZI, STEM_HANGUL, STEM_HANZI } from '../../tools/bazi/glyphs.ts'
import { type AnnualCalendar, type AnnualMonth, annualCalendar } from './annual-months.ts'
import type { HubAnnual } from './featured-data.ts'

// 首页年度色带（openspec annual-report-2027 design 决策 5；设计稿 docs/design/prototypes/annual-2027-entry/SPEC.md）：
// 首屏与精选区之间一条整行的反色块，是首页唯一的反色块。按钮是个人年度报告页，文字链接是当年生肖运势
// （韩语多一条토정비결）；这些工具在色带出现期间不进季节位与副卡，每个工具在首页仍只链接一次。
// 年份来自季节窗口（featured.ts 的 SEASON_YEARS），年干支、立春日期与十二个月由 `@xuanxue/bazi` 在构建时算出，
// 小标、标题、按钮里的年份与日期都随之换年，文案里不写死。

/** 色带与首屏页内跳转共用的锚点 */
export const ANNUAL_ANCHOR = 'annual'

/** 东方站英文小标里的年名（「Year of the Fire Goat」）：天干五行加生肖，与 en 流年页的写法一致 */
const EN_STEM_ELEMENT: Readonly<Record<Stem, string>> = {
  jia: 'Wood',
  yi: 'Wood',
  bing: 'Fire',
  ding: 'Fire',
  wu: 'Earth',
  ji: 'Earth',
  geng: 'Metal',
  xin: 'Metal',
  ren: 'Water',
  gui: 'Water',
}
const EN_BRANCH_ANIMAL: Readonly<Record<Branch, string>> = {
  zi: 'Rat',
  chou: 'Ox',
  yin: 'Tiger',
  mao: 'Rabbit',
  chen: 'Dragon',
  si: 'Snake',
  wu: 'Horse',
  wei: 'Goat',
  shen: 'Monkey',
  you: 'Rooster',
  xu: 'Dog',
  hai: 'Pig',
}

/**
 * 小标后的一句（东方站）：该年干支与立春日期（「丁未年 · 2 月 4 日立春起」），都按年份算出。
 * 韩语写干支读音、英文写五行加生肖；没有该年的构建数据时不显示这一句。
 */
function eastEyebrow(calendar: AnnualCalendar | null | undefined) {
  if (!calendar) return undefined
  const { lichun } = calendar
  const { stem, branch } = calendar.pillar
  const eyebrow = {
    ganzhi:
      currentAppLocale() === 'ko'
        ? `${STEM_HANGUL[stem]}${BRANCH_HANGUL[branch]}`
        : `${STEM_HANZI[stem]}${BRANCH_HANZI[branch]}`,
    month: lichun.month,
    day: lichun.day,
    monthName: monthNames()[lichun.month - 1] ?? '',
    element: EN_STEM_ELEMENT[stem],
    animal: EN_BRANCH_ANIMAL[branch],
  }
  return m.annual_band_east_eyebrow(eyebrow)
}

/** 东方站文字链接的锚文本（含目标页主词）；年度生肖枢纽的 id 随年份生成，其余按 id */
function eastLinkLabel(id: string, year: number): string {
  return id === 'tojeong'
    ? m.annual_band_east_link_tojeong({ year })
    : m.annual_band_east_link_zodiac({ year })
}

function bandCopy(site: SiteId, { year }: HubAnnual, calendar?: AnnualCalendar | null) {
  return site === 'east'
    ? {
        eyebrow: eastEyebrow(calendar),
        title: m.annual_band_east_title({ year }),
        summary: m.annual_band_east_summary({ year }),
        cta: m.annual_band_east_cta({ year }),
        jump: m.annual_band_east_jump(),
      }
    : {
        eyebrow: m.annual_band_west_eyebrow(),
        title: m.annual_band_west_title({ year }),
        summary: m.annual_band_west_summary(),
        cta: m.annual_band_west_cta({ year }),
        jump: m.annual_band_west_jump(),
      }
}

// 反色块里焦点环取 on-inverse：默认的墨色焦点环落在墨黑底上看不见
const focusRing =
  'focus-visible:outline-2 focus-visible:outline-on-inverse focus-visible:outline-offset-3'

export function AnnualBand({
  annual,
  site,
  calendar = annualCalendar(annual.year),
}: {
  annual: HubAnnual
  site: SiteId
  /** 该年立春日期与十二个月；默认取构建时算好的数据，测试传入 `resolveAnnualMonths` 的结果 */
  calendar?: AnnualCalendar | null
}) {
  // 韩语标题与按钮按词换行
  const keep = currentAppLocale() === 'ko' ? 'break-keep' : ''
  // 日语系统字体的数字偏宽，图形栏占 5 份时「10月11月12月」贴在一起：日语改成两栏各 6 份，给月份行留出间隔
  const [textSpan, artSpan] =
    currentAppLocale() === 'ja'
      ? ['lg:col-span-6', 'lg:col-span-6']
      : ['lg:col-span-7', 'lg:col-span-5']
  const copy = bandCopy(site, annual, calendar)
  return (
    <section
      id={ANNUAL_ANCHOR}
      aria-labelledby="annual-title"
      data-landing-block="annual"
      className="scroll-mt-6"
    >
      <PageWidth>
        <div className="grid items-center gap-6 rounded-object bg-inverse p-6 text-on-inverse sm:p-8 lg:grid-cols-12 lg:gap-12">
          <div className={`flex min-w-0 flex-col items-start gap-3 ${textSpan}`}>
            <p className="m-0 flex items-center gap-2 text-caption">
              <ToolLabel kind="new">{annual.year}</ToolLabel>
              {copy.eyebrow && <span className="text-on-inverse/72">{copy.eyebrow}</span>}
            </p>
            <h2
              id="annual-title"
              className={`m-0 text-balance font-heading text-on-inverse text-title ${keep}`}
            >
              {copy.title}
            </h2>
            <p className="m-0 text-body text-on-inverse/80">{copy.summary}</p>
            <div className="mt-1 flex w-full flex-wrap items-center gap-x-6 gap-y-1">
              <a
                href={annual.report.href}
                data-tool={annual.report.id}
                data-annual-cta
                data-annual-entry="home_banner"
                className={`inline-flex min-h-12 items-center justify-center whitespace-nowrap rounded-full bg-primary px-8 font-medium text-body text-primary-foreground no-underline transition-opacity hover:opacity-90 max-sm:w-full ${focusRing} ${keep}`}
              >
                {copy.cta}
              </a>
              {site === 'east' &&
                annual.links.map((link) => (
                  <a
                    key={link.id}
                    href={link.href}
                    data-tool={link.id}
                    className={`inline-flex min-h-11 items-center text-body text-brand-ink underline underline-offset-4 hover:decoration-2 max-sm:w-full max-sm:justify-center ${focusRing}`}
                  >
                    {eastLinkLabel(link.id, annual.year)}
                    <span aria-hidden="true">&nbsp;→</span>
                  </a>
                ))}
            </div>
          </div>
          {/* 图形栏（大字与十二个月格）整栏是装饰：首屏文字元素上限不计它（data-fold-graphic，e2e/visual-rules，设计师 2026-12-10）。
              这一栏里以后放了要人读的句子或能点的东西，要去掉该标记重新计入 */}
          <div
            aria-hidden="true"
            data-fold-graphic
            className={`flex min-w-0 flex-col gap-4 ${artSpan}`}
          >
            {site === 'east' ? (
              annual.mark && (
                <p className="m-0 font-heading text-display text-on-inverse">{annual.mark}</p>
              )
            ) : (
              <FourPointStar />
            )}
            {site === 'east' ? <EastMonths months={calendar?.months ?? []} /> : <WestMonths />}
          </div>
        </div>
      </PageWidth>
    </section>
  )
}

const monthRow = 'm-0 grid list-none grid-cols-12 border-on-inverse/24 border-t p-0'
const monthCell =
  'flex min-w-0 flex-col items-center gap-1 border-on-inverse/12 pt-3 not-first:border-l'
const monthName = 'whitespace-nowrap text-caption text-on-inverse/72'

/** 公历月的短名（「2月」「Feb」「2월」），文案里用逗号分隔的 12 项；不用 Intl，服务端与浏览器输出一致 */
function monthNames(): readonly string[] {
  return m.annual_band_months().split(',')
}

/** 月份名：电脑写短名，手机只写数字 */
function MonthName({ month, names }: { month: number; names: readonly string[] }) {
  return (
    <span className={monthName}>
      <span className="sm:hidden">{month}</span>
      <span className="max-sm:hidden">{names[month - 1]}</span>
    </span>
  )
}

/** 东方站月份行：寅月到丑月，每格天干在上、地支在下，下面是该月节气所在的公历月 */
function EastMonths({ months }: { months: readonly AnnualMonth[] }) {
  if (months.length === 0) return null
  const names = monthNames()
  return (
    <ol data-annual-months className={monthRow}>
      {months.map(({ stem, branch, gregorianMonth }) => (
        <li key={branch} className={monthCell}>
          <span className="flex flex-col items-center font-heading text-body/6">
            <span>{STEM_HANZI[stem]}</span>
            <span>{BRANCH_HANZI[branch]}</span>
          </span>
          <MonthName month={gregorianMonth} names={names} />
        </li>
      ))}
    </ol>
  )
}

/** 西方站月份行：1–12，下面是月份缩写（手机不显示缩写） */
function WestMonths() {
  const names = monthNames()
  return (
    <ol data-annual-months className={monthRow}>
      {names.map((name, index) => (
        <li key={name} className={monthCell}>
          <span className="font-heading text-caption sm:text-subtitle">{index + 1}</span>
          <span className={`${monthName} max-sm:hidden`}>{name}</span>
        </li>
      ))}
    </ol>
  )
}

/** 西方站的四角星线描（设计稿 annual-2027-entry：56，手机 44，线宽 1.5） */
function FourPointStar() {
  return (
    <svg
      viewBox="0 0 56 56"
      aria-hidden="true"
      className="size-11 text-on-inverse sm:size-14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
    >
      <path d="M28 4C30 20 36 26 52 28C36 30 30 36 28 52C26 36 20 30 4 28C20 26 26 20 28 4Z" />
    </svg>
  )
}

/**
 * 首屏里的页内跳转（SPEC §3）：只在手机与平板竖排（首屏插画叠在标题上方的宽度）显示，点了滚到色带。
 * 页内锚点，不是工具链接；统计用 `data-annual-jump` 与色带按钮分开看。
 */
export function AnnualJump({ annual, site }: { annual: HubAnnual; site: SiteId }) {
  return (
    <a
      href={`#${ANNUAL_ANCHOR}`}
      data-annual-jump
      className="inline-flex min-h-11 items-center gap-2 self-center text-caption text-ink underline underline-offset-4 hover:decoration-2 lg:hidden"
    >
      <ToolLabel kind="new">{annual.year}</ToolLabel>
      <span>
        {bandCopy(site, annual).jump}
        <span aria-hidden="true"> ↓</span>
      </span>
    </a>
  )
}
